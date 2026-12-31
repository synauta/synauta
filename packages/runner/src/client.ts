// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { readFile, writeFile, mkdir, rename, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { userPaths } from './home.js';
import { randomUUID, createHash } from 'node:crypto';
import {
  AdvisorJob, ClaimResponse,
  RunnerWork,
  AttachmentView,
  RunnerRegistered,
  RunnerControl,
  CompletePost,
  type RemoteWork,
  type Completion,
  type Capabilities,
  type Feature,
  type WorkReportInput,
  type RunEvent,
  type ActivityUpdateInput,
  publicWorkSummary,
} from '@synauta/contracts';
import type { z } from 'zod';
import type { Config } from './config.js';
import {computerName} from './computer-name.js';
import {classifyFailure} from './failures.js';
import {UpdateChecker} from '@synauta/contracts/updates';
import {BUILD_INFO, RUNNER_POLICY, RunnerSoftware, RUNNER_UPGRADE, StepApprovalState, type StepFacts, type StepApprovalOptionInput, type TurnResultInput, type FailureReportInput, failureReason, parseFailureReport} from '@synauta/contracts';
import {activeUpgrade} from './upgrade-state.js';
import {currentInstallMethod} from './installation.js';
import { readSecret } from './config.js';
export class ProtocolError extends Error {
  constructor(readonly status: number, message='Runner request rejected', readonly unsupported=false, readonly code?: string, readonly problem?: string) {
    super(message);
  }
}
/** Explains to the local operator why the connector is not online. */
export function connectionProblem(error: unknown, config: Pick<Config,'server'|'credentialFile'>) {
  if (error instanceof ProtocolError) {
    if (error.unsupported) return error.message;
    if (error.status === 401) return `Synauta rejected this connector's credential (${config.credentialFile}). If the runner credential was rotated or revoked in Agents & connections, save the new credential to that file with mode 600; the connector reconnects without a restart. Otherwise pair this connection again. Retrying.`;
    if (error.status === 403) return `Synauta did not authorize an agent in this connection${error.code ? ` (${error.code})` : ''}. Check that each agent is still enabled for this runner in Agents & connections. Retrying.`;
    if (error.code === 'repository_mapping_busy') return 'Repository checkouts changed while this runner has active work. Registration resumes after that work finishes. Retrying.';
    return `Synauta rejected the connection (HTTP ${error.status}${error.code ? `, ${error.code}` : ''}). Retrying.`;
  }
  if (error instanceof Error && (error.name === 'TypeError' || error.name === 'TimeoutError' || error.name === 'AbortError')) return `Cannot reach ${config.server} (${error.message}). Retrying.`;
  return `Connection failed: ${error instanceof Error ? error.message : String(error)}. Retrying.`;
}
export type SubmitResult = (result: TurnResultInput, files?: readonly Required<AdapterResult['files'][number]>[]) => Promise<string|null>;
export type AdapterResult = {
  text: string;
  nativeSession: { id: string } | null;
  resumed: boolean;
  usage: Completion['usage'];
  replyRequests: Completion['replyRequests'];
  handoffs?: Completion['handoffs'];
  decisions?: Completion['decisions'];
  approval?: Completion['approval'];
  files: { filename: string; bytes: Uint8Array; uploadKey?:string }[];
};
/**
 * With `long-turns` (P3, P6): what an executor exchanges with Synauta while a turn runs. The owner may extend
 * the turn's deadline and add guidance; the executor reports the agent's steps.
 */
export type TurnChannel = {
  /** Sends the agent's steps and plan to the room. Never rejects; a server that refuses them stops receiving them. */
  activity(update: ActivityUpdateInput): Promise<void>;
  /** The turn's deadline now, in epoch milliseconds. */
  deadline(): number;
  /** Guidance from the owner that the agent has not received yet, oldest first. */
  guidance(): {id: string; text: string}[];
  /** Records that the agent received this guidance; the room shows it as delivered. */
  delivered(ids: string[]): Promise<void>;
};
/** One agent step the owner answers in Synauta, with the agent's own options. */
export type StepQuestion = {facts?:StepFacts;recheck?:()=>Promise<boolean>;waiting?:()=>Promise<void>;requestedAt?:string;requestKey:string;title:string;detail:string;options:StepApprovalOptionInput[]};
export type StepAnswer = {refusal?:string;status:'selected'|'lapsed'|'expired'|'cancelled';optionId:string|null};
export interface Executor {
  advise?(instanceId:string, context:string, signal:AbortSignal):Promise<string>;
  concurrency?(instanceId:string):number;
  repositoryMappingRevision?():string;
  repositoryBindings?():{id:string;name:string}[];
  bindingIds?(instanceId:string):string[];
  quiescent?(work:RemoteWork):boolean;

  features?(): Feature[];
  capabilities(instanceId: string): z.infer<typeof Capabilities>;
  execute(
    work: RemoteWork,
    signal: AbortSignal,
    emit: (text: string) => Promise<void>,
    download: (attachmentId: string) => Promise<Uint8Array>,
    report?: (report:WorkReportInput)=>Promise<void>,
    consumeApproval?: (approvalId:string,payloadHash:string)=>Promise<boolean>,
    /** `signal` aborts when the agent's program no longer waits: the request then closes as unanswered. */
    askOwner?: (request:StepQuestion,signal:AbortSignal)=>Promise<StepAnswer>,
    /** Sends a work turn's structured result; resolves to null when accepted, or the server's reason. */
    submitResult?: SubmitResult,
    /** Present only when the server negotiated `long-turns`. */
    turn?: TurnChannel,
  ): Promise<AdapterResult>;
}
export class RunnerClient {
  private runnerId = '';
  private software = RunnerSoftware.parse({version:BUILD_INFO.version,commit:BUILD_INFO.commit,buildTime:BUILD_INFO.buildTime,host:computerName().slice(0,253),protocol:RUNNER_POLICY.protocol,installMethod:currentInstallMethod()});
  private readonly updates = new UpdateChecker(join(userPaths().cache,'npm.json'),'npm');
  private nextUpdateCheck = 0;
  private async updateNotice() {
    if(Date.now()<this.nextUpdateCheck)return;
    this.nextUpdateCheck=Date.now()+3600000;
    const result=await this.updates.check();this.software.latestStable=result.latestVersion;
    const notice=await this.updates.notice();if(notice)console.error(notice);
  }
  private readonly active=new Map<string,AbortController>();
  private readonly inFlight=new Set<string>();
  private recovery=Promise.resolve();
  private advice=false;
  /** How often a running advice session asks whether it is still wanted. */
  adviceCheckMs=5000;
  private concurrent=false;
  private reportsReadiness=false;
  private recoversClaims=false;
  private acceptingWork:boolean|undefined;
  private readiness=Promise.resolve();
  private syncReadiness() {
    const next=this.readiness.then(async()=>{
      const pause=await activeUpgrade(this.config.stateDirectory);
      if(this.reportsReadiness&&this.acceptingWork!==!pause){
        await this.request('/v1/runners/'+this.runnerId+'/heartbeat',{runnerId:this.runnerId,leases:[],acceptingWork:!pause},this.lifecycle.signal);
        this.acceptingWork=!pause;
      }
      return pause;
    });
    this.readiness=next.then(()=>{},()=>{});
    return next;
  }
  private capacity=1;
  private capacitySignature='';
  private advertisedConcurrency(){return JSON.stringify(this.config.instances.map(i=>[i.id,this.executor.concurrency?.(i.id)??1]));}
  private stopping = false;
  private readonly lifecycle = new AbortController();
  constructor(
    readonly config: Config,
    readonly executor: Executor,
    private readonly fetcher: typeof fetch = fetch,
  ) {}
  async download(work: RemoteWork, id: string, signal: AbortSignal): Promise<Uint8Array> {
    const attachment = work.context.messages.flatMap(message => message.attachments).find(file => file.id === id);
    if (!attachment) throw new Error('Attachment is not in the current work');
    const access = this.config.accessClientIdFile && this.config.accessClientSecretFile ? {
      'CF-Access-Client-Id': readSecret(this.config.accessClientIdFile),
      'CF-Access-Client-Secret': readSecret(this.config.accessClientSecretFile),
    } : {};
    const response = await this.fetcher(`${this.config.server}/v1/runs/${work.lease.runId}/attachments/${id}`, {
      redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(35000)]),
      headers: {authorization: 'Bearer ' + readSecret(this.config.credentialFile), 'x-synauta-fence': String(work.lease.fencingToken), ...access},
    });
    if (!response.ok || !response.body) throw new Error('Attachment download failed');
    const chunks: Uint8Array[] = []; let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > attachment.size || size > 20 * 1024 * 1024) throw new Error('Attachment size differs');
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks);
    if (size !== attachment.size || createHash('sha256').update(bytes).digest('hex') !== attachment.sha256) throw new Error('Attachment checksum differs');
    return bytes;
  }
  async request(
    path: string,
    body: unknown,
    signal?: AbortSignal,
    headers: Record<string, string> = {},
  ) {
    const credential = readSecret(this.config.credentialFile);
    const access =
      this.config.accessClientIdFile && this.config.accessClientSecretFile
        ? {
            'CF-Access-Client-Id': readSecret(this.config.accessClientIdFile),
            'CF-Access-Client-Secret': readSecret(
              this.config.accessClientSecretFile,
            ),
          }
        : {};
    const response = await this.fetcher(this.config.server + path, {
      method: 'POST',
      redirect: 'error',
      headers: {
        authorization: 'Bearer ' + credential,
        ...access,
        ...(body instanceof Uint8Array
          ? {}
          : { 'content-type': 'application/json' }),
        ...headers,
      },
      body:
        body instanceof Uint8Array ? Buffer.from(body) : JSON.stringify(body),
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(35000)])
        : AbortSignal.timeout(35000),
    });
    if (!response.ok) {
      const error=await response.json().catch(()=>null) as {error?:string;problem?:unknown;minimumVersion?:string;protocol?:{min:number;max:number}}|null;
      if(error?.error==='runner_unsupported' && response.status===409){
        // Never display server-provided text or retry a policy refusal as a schema downgrade.
        throw new ProtocolError(409,RUNNER_UPGRADE,true,'runner_unsupported');
      }
      throw new ProtocolError(response.status,'Runner request rejected',false,typeof error?.error==='string'?error.error.slice(0,100):undefined,typeof error?.problem==='string'?error.problem.slice(0,1000):undefined);
    }
    return response.json() as Promise<unknown>;
  }
  private async retry(
    path: string,
    body: unknown,
    signal?: AbortSignal,
    headers: Record<string, string> = {},
  ) {
    let last: unknown;
    for (let n = 0; n < 3; n++) {
      try {
        return await this.request(path, body, signal, headers);
      } catch (error) {
        if (
          error instanceof ProtocolError &&
          error.status !== 429 &&
          error.status < 500
        )
          throw error;
        last = error;
        if (signal?.aborted) throw error;
        await new Promise((resolve) => setTimeout(resolve, 500 * (n + 1)));
      }
    }
    throw last;
  }
  async register() {
    const signature=this.advertisedConcurrency();
    const features=this.executor.features?.() ?? [];
    const registration = {
        protocol: 'v1' as const,
        instances: this.config.instances.map((i) => ({
          id: i.id,
          capabilities: this.executor.capabilities(i.id),
        })),
        repositoryBindings: this.executor.repositoryBindings?.() ?? [],
    };
    let data:unknown;
    // Keep the v0.4.0 baseline, including software and capacity. Drop only
    // newer features in reverse release order, with one attempt per feature.
    const advertised=new Set<Feature>([...features,'execution-timing']);
    const capacity=this.executor.concurrency ? {
      ...(this.executor.repositoryMappingRevision?{mappingRevision:this.executor.repositoryMappingRevision()}:{}),
      connector:this.config.maximum??6,
      agents:this.config.instances.map(i=>({id:i.id,maximum:i.maximum??3,verified:this.executor.concurrency?.(i.id)??1,repositoryBindingIds:this.executor.bindingIds?.(i.id)??[]})),
    } : undefined;
    if(capacity){
      advertised.add('concurrent-execution');
      advertised.add('admission-readiness');
    }
    const optional:Feature[]=[
      'plan-changes','step-rules','reviewed-plans','release-restore','ready-answers','contitext-recording','step-clock','program-checks','check-applicability','advisor','room-checks','sign-in-on-open','work-failures','tool-sign-in','finish-recovery','finish-integration','check-gates','external-checks','failure-reports',
      'browser-tools','long-turns','plan-lead','criteria-status','work-planning','owner-briefing','room-rules',
    ];
    for(;;){
      const instances=registration.instances.map(instance=>{
        const capabilities={...instance.capabilities};
        if (!advertised.has('browser-tools')) delete capabilities.browser;
        if (!advertised.has('program-checks')) {
          delete capabilities.permissionWaitSeconds;
          delete capabilities.parallelAdvice;
        }
        return {...instance,capabilities};
      });
      try {
        data=await this.retry('/v1/runners/register',{...registration,instances,features:[...advertised],software:this.software,capacity});
        break;
      } catch(error) {
        const drop=optional.find(feature=>advertised.has(feature));
        if(!(error instanceof ProtocolError) || error.status!==400 || !drop)throw error;
        advertised.delete(drop);
      }
    }
    const response=RunnerRegistered.parse(data);
    this.runnerId = response.runner.id;
    this.advice=response.features?.includes('advisor')===true;
    this.capacitySignature=signature;
    this.concurrent=response.features?.includes('concurrent-execution')===true;
    this.reportsReadiness=response.features?.includes('admission-readiness')===true;
    // A server with dispatch also takes claim recovery and failure details.
    this.recoversClaims=response.features?.includes('dispatch')===true;
    this.acceptingWork=undefined;
    if(registration.repositoryBindings.length&&!this.concurrent)throw new Error('Repository protection requires a server and connector supporting concurrent execution');
    this.capacity=this.concurrent?Math.min(this.config.maximum??6,response.runner.capacity?.connector??1):1;
    if(response.compatibility?.status==='update_available')void this.updates.claimNotice().then(show=>{if(show)console.error(response.compatibility!.message);});
    void this.updateNotice();
    for (const instance of response.instances) {
      if (instance.adapter !== 'external-agent' || !this.config.instances.some(i => i.id === instance.id))
        throw new Error('External agent registration differs from server');
    }
    return response;
  }
  stop() {
    this.stopping = true;
    this.lifecycle.abort();
    for(const controller of this.active.values())controller.abort('runner_stopped');
  }
  private async persist(path:string,value:unknown) {
    await mkdir(this.config.stateDirectory,{recursive:true,mode:0o700});
    await writeFile(path+'.tmp',JSON.stringify(value),{mode:0o600});await rename(path+'.tmp',path);
  }
  private async deliver(completion:Completion) {
    try {await this.retry('/v1/runs/'+completion.runId+'/complete',completion);}
    catch(error) {
      if(!(error instanceof ProtocolError && [404,409].includes(error.status)))throw error;
      if(completion.quiescent===true && error.status===409) {
        try {await this.retry('/v1/runs/'+completion.runId+'/settle',{fencingToken:completion.fencingToken,quiescent:true});}
        catch(settleError){if(!(settleError instanceof ProtocolError && [404,409].includes(settleError.status)))throw settleError;}
      }
    }
  }
  async recover() {
    const operation=this.recovery.then(async()=>{
      await mkdir(this.config.stateDirectory,{recursive:true,mode:0o700});
      // Migrate the old single completion journal without replaying its execution.
      const legacy=join(this.config.stateDirectory,'completion.json');
      let old:unknown=null;try{old=JSON.parse(await readFile(legacy,'utf8'));}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')console.error(`The saved completion journal cannot be read (${journalProblem(error)}); it is kept for inspection.`);}
      const value=old?CompletePost.safeParse(old):null;
      if(value&&!value.success)console.error('The saved completion journal is not valid; it is kept for inspection.');
      if(value?.success){try{await this.deliver(value.data);await this.persist(legacy,null);}catch{console.error('A saved completion is awaiting acknowledgement; its journal is retained.');}}
      const files=(await readdir(this.config.stateDirectory)).filter(f=>/^run-[a-f0-9-]{36}\.json$/.test(f));
      for(const file of files){
        const path=join(this.config.stateDirectory,file);if(this.inFlight.has(path))continue;
        // A run that finishes after the listing removes its journal: nothing is left to recover.
        // One unreadable journal is reported and kept; the others are still recovered.
        let record:{phase:string;requestId:string;work?:RemoteWork;completion?:Completion};
        try{record=JSON.parse(await readFile(path,'utf8')) as typeof record;}
        catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')continue;console.error(`A saved run journal cannot be read (${journalProblem(error)}); it is kept for inspection.`);continue;}
        let completion:Completion;
        try {
        if(record.phase==='complete')completion=CompletePost.parse(record.completion);
        else {
          // A lost claim acknowledgement is resolved with exactly the original key.
          const work=record.work ? RunnerWork.parse(record.work) : ClaimResponse.parse(await this.retry('/v1/runs/claim',{runnerId:this.runnerId,requestId:record.requestId,waitSeconds:0,...(this.recoversClaims?{recover:true}:{})})).work;
          if(!work){await rm(path,{force:true});continue;}
          completion=CompletePost.parse({runId:work.lease.runId,fencingToken:work.lease.fencingToken,status:'failed',errorCode:'runner_restarted',...(work.features?.some(feature=>feature==='concurrent-execution'||feature==='action-approvals')?{quiescent:record.phase==='claiming'}:{})});
          await this.persist(path,{phase:'complete',requestId:record.requestId,completion});
        }
        await this.deliver(completion);await rm(path,{force:true});
        } catch(error) {
          if(error instanceof ProtocolError&&error.unsupported)throw error;
          // A rejected credential is reported once by the connection loop; keep the
          // journals for when the credential is restored instead of blaming each run.
          if(error instanceof ProtocolError&&(error.status===401||error.status===403))break;
          console.error('A saved run is awaiting reconciliation; its journal and server hold are retained.');
        }
      }
    });
    this.recovery=operation.catch(()=>{});return operation;
  }
  private async advisorOnce() {
    if (!this.advice || !this.executor.advise) return false;
    const job = AdvisorJob.nullable().parse(await this.request('/v1/runners/advisor/claim',{},this.lifecycle.signal));
    if (!job) return false;
    const stopped = new AbortController();
    const signal = AbortSignal.any([this.lifecycle.signal,AbortSignal.timeout(270000),stopped.signal]);
    this.inFlight.add(job.id);
    const pulse = setInterval(()=>{
      void this.request('/v1/runners/'+this.runnerId+'/heartbeat',{runnerId:this.runnerId,leases:[]},signal).catch(()=>{});
    },15000);
    // A withdrawn, moved or decided question, or one that yields to work, stops its session. An older server
    // without this route is never taken for a stop.
    const check = setInterval(()=>{
      void this.request('/v1/runners/advisor/status',{id:job.id},signal).then(
        value=>{if((value as {active?:unknown}|null)?.active===false)stopped.abort('advice_stopped');},()=>{});
    },this.adviceCheckMs);
    try {
      let result: {text:string} | {failure:FailureReportInput|'timeout'};
      try {
        const text = await this.executor.advise(job.instanceId,job.context,signal);
        const secret = readSecret(this.config.credentialFile);
        result = {text:(secret ? text.replaceAll(secret,'[redacted]') : text).slice(0,12000)};
      } catch (error) {
        const report = classifyFailure(error);
        result = {failure:signal.aborted ? 'timeout' : report ?? {code:'other'}};
      }
      await this.retry('/v1/runners/advisor/reply',{id:job.id,...result},this.lifecycle.signal);
      return true;
    } finally { clearInterval(pulse); clearInterval(check); this.inFlight.delete(job.id); }
  }

  /** Advice is claimed by its own loops, never by a work worker, so a question never takes a place that work could use. */
  async adviseOnce() { return this.advisorOnce(); }

  async once(waitSeconds = 0) {
    const requestId=randomUUID(),path=join(this.config.stateDirectory,`run-${requestId}.json`);
    this.inFlight.add(path);
    try {
      await this.persist(path,{phase:'claiming',requestId});
      const reply=ClaimResponse.parse(await this.retry('/v1/runs/claim',{runnerId:this.runnerId,requestId,waitSeconds},this.lifecycle.signal));
      if(!reply.work){await rm(path,{force:true});return false;}
      const work=reply.work;
      // Durable before executing; a crash in this phase is uncertain, never replayable.
      await this.persist(path,{phase:'executing',requestId,work});
      const completion=await this.execute(work,reply.cancellations);
      await this.persist(path,{phase:'complete',requestId,completion});
      await this.deliver(completion);await rm(path,{force:true});return true;
    }finally{this.inFlight.delete(path);}
  }
  private async execute(work:RemoteWork,cancellations:string[]):Promise<Completion> {
    if(this.active.has(work.lease.runId))throw new Error('Duplicate active run');
    const controller=new AbortController();
    this.active.set(work.lease.runId,controller);
    if(this.stopping)controller.abort('runner_stopped');
    else if(cancellations.includes(work.lease.runId))controller.abort('server_cancelled');
    let entered=false,finished=false;
    let sequence = 0;
    let completion: Completion;
    let heartbeatBusy = false;
    const fences = {
      runId: work.lease.runId,
      fencingToken: work.lease.fencingToken,
    };
    // The server holds the run until this time; each heartbeat extends it.
    let leaseUntil = Date.parse(work.lease.expiresAt);
    let interrupted = false;
    const longTurns = work.features?.includes('long-turns') === true;
    let deadline = Date.parse(work.deadlineAt);
    const guidance = new Map<string, string>(), handed = new Set<string>();
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      if (timeout) clearTimeout(timeout);
      timeout = setTimeout(() => controller.abort(work.deadlineReason ?? 'run_timeout'), Math.max(1, deadline - Date.now()));
    };
    // A heartbeat already in flight before a step paused or resumed must not
    // overwrite the deadline returned by that newer step response.
    const apply = async (response: Promise<unknown>) => {
      const previous = deadline;
      const control = RunnerControl.parse(await response);
      for (const lease of control.leases) if (lease.runId === work.lease.runId) leaseUntil = Date.parse(lease.expiresAt);
      if (longTurns) {
        // The owner extended the turn: the local timer follows the server's deadline.
        if (deadline === previous) for (const item of control.deadlines ?? []) if (item.runId === work.lease.runId && Date.parse(item.deadlineAt) !== deadline) { deadline = Date.parse(item.deadlineAt); if (timeout) arm(); }
        for (const item of control.guidance ?? []) if (item.runId === work.lease.runId && !handed.has(item.id)) guidance.set(item.id, item.text);
      }
      if (interrupted) { interrupted = false; console.error('Connection to Synauta restored; the reply continues.'); }
      if (control.cancellations.includes(work.lease.runId)) controller.abort('server_cancelled');
    };
    // A short network drop (Wi-Fi reconnecting, a captive portal) must not end a reply the
    // server still holds: keep trying until the lease runs out, then give the run up.
    const whileLeased = async (send: () => Promise<unknown>): Promise<unknown> => {
      for (let n = 0; ; n++) {
        if (n > 0 && controller.signal.aborted) throw new Error('Run ended');
        try { return await send(); }
        catch (error) {
          if (error instanceof ProtocolError && error.status !== 429 && error.status < 500) throw error;
          if (controller.signal.aborted || Date.now() + 2000 >= leaseUntil) throw error;
          if (!interrupted) { interrupted = true; console.error(`Cannot reach Synauta during a reply; retrying until ${new Date(leaseUntil).toLocaleTimeString()}.`); }
          await new Promise(resolve => { const t = setTimeout(resolve, Math.min(2000 * (n + 1), 8000, Math.max(0, leaseUntil - Date.now() - 2000))); controller.signal.addEventListener('abort', () => { clearTimeout(t); resolve(null); }, {once: true}); });
        }
      }
    };
    const heartbeat = setInterval(() => {
      if (heartbeatBusy) return;
      heartbeatBusy = true;
      void apply(whileLeased(() => this.retry('/v1/runners/' + this.runnerId + '/heartbeat', {
        runnerId: this.runnerId,
        software:this.software,
        leases: [fences],
      })))
        .catch(() => controller.abort('connection_lost'))
        .finally(() => {
          heartbeatBusy = false;
        });
    }, 15000);
    arm();
    let eventQueue=Promise.resolve(),eventsUnavailable=false;let reportCount=0;
    const event=(value:z.infer<typeof RunEvent>)=> {
      const next=eventQueue.then(async()=>{
        if(eventsUnavailable)return;
        const body={...fences,sequence:++sequence,event:value};
        try {await apply(whileLeased(()=>this.retry('/v1/runs/'+work.lease.runId+'/events',body,controller.signal)));}
        catch(error){if(value.type!=='work_status')throw error;eventsUnavailable=true;}
      });
      eventQueue=next;void next.catch(()=>controller.abort('connection_lost'));return next;
    };
    // Optional events (P6): a refusal consumes no sequence and only stops that kind of event.
    let activityUnavailable=false;
    const optional=(value:z.infer<typeof RunEvent>)=>{
      const next=eventQueue.then(async()=>{
        if(eventsUnavailable||activityUnavailable||controller.signal.aborted)return;
        try {await apply(whileLeased(()=>this.retry('/v1/runs/'+work.lease.runId+'/events',{...fences,sequence:sequence+1,event:value},controller.signal)));sequence++;}
        catch(error){if(error instanceof ProtocolError&&error.status>=400&&error.status<500){activityUnavailable=true;return;}throw error;}
      });
      eventQueue=next;void next.catch(()=>controller.abort('connection_lost'));return next.catch(()=>{});
    };
    const secret=()=>{try{return readSecret(this.config.credentialFile);}catch{return '';}};
    // A failure report (v0.4.2) goes out even after the run was aborted, in order with other events,
    // with its own short timeout; when it cannot be delivered, the completion still carries it.
    const reportFailure=(report:FailureReportInput)=>{
      const next=eventQueue.catch(()=>{}).then(async()=>{
        if(eventsUnavailable)return;
        try {await this.retry('/v1/runs/'+work.lease.runId+'/events',{...fences,sequence:sequence+1,event:{type:'failure_report',report}},AbortSignal.timeout(5000));sequence++;}
        catch {/* The completion carries the report. */}
      });
      eventQueue=next;return next;
    };
    const channel:TurnChannel|undefined=longTurns?{
      activity:async update=>{const hide=(text:string)=>{const value=secret();return value?text.replaceAll(value,'[redacted]'):text;};
        await optional({type:'activity',...update,steps:update.steps.map(step=>({...step,title:hide(step.title)})),...(update.plan?{plan:update.plan.map(entry=>({...entry,content:hide(entry.content)}))}:{})});},
      deadline:()=>deadline,
      guidance:()=>[...guidance].map(([id,text])=>({id,text})),
      delivered:async ids=>{const fresh=ids.filter(id=>guidance.delete(id));for(const id of fresh)handed.add(id);for(let i=0;i<fresh.length;i+=16)await optional({type:'guidance_delivered',ids:fresh.slice(i,i+16)});},
    }:undefined;
    let pendingDelta = '';
    let lastDelta = 0;
    // Batch deltas, but never hold a tail: an agent may pause mid-sentence to think or use tools.
    let trailing: ReturnType<typeof setTimeout> | undefined;
    const flush = async (force = false) => {
      if (!pendingDelta) return;
      const wait = 250 - (Date.now() - lastDelta);
      if (!force && wait > 0 && pendingDelta.length < 4096) {
        trailing ??= setTimeout(() => { trailing = undefined; void flush(true).catch(() => {}); }, wait);
        return;
      }
      if (trailing) { clearTimeout(trailing); trailing = undefined; }
      const text = pendingDelta;
      pendingDelta = '';
      lastDelta = Date.now();
      await event({type:'delta',text});
    };
    try {
      if (controller.signal.aborted) throw new Error('Cancelled');
      entered=true;
      // Stage queued artifacts before the result event. Completion attaches the same bytes
      // to the message, including files queued after submission.
      const staged = new Map<string,string>();
      const uploadFiles = async (files: readonly AdapterResult['files'][number][]) => {
        if(files.length>8||files.reduce((n,f)=>n+f.bytes.length,0)>20*1024*1024)throw new Error('Artifact limit exceeded');
        const ids: string[] = [];
        for (const file of files) {
          const key = file.uploadKey ?? randomUUID();
          const prior = staged.get(key);
          if (prior) { ids.push(prior); continue; }
          const hash=createHash('sha256').update(file.bytes).digest('hex');
          const uploaded = AttachmentView.parse(await this.retry(
            '/v1/runs/' + work.lease.runId + '/files',
            file.bytes,
            controller.signal,
            {
              'content-type': 'application/octet-stream',
              'x-synauta-fence': String(work.lease.fencingToken),
              'x-synauta-file-key': key,
              'x-synauta-filename': encodeURIComponent(file.filename),
              'x-synauta-file-size': String(file.bytes.length),
              'x-synauta-file-sha256':hash,
            },
          ));
          if(uploaded.sha256!==hash||uploaded.size!==file.bytes.length||uploaded.roomId!==work.roomId||uploaded.direction!=='out'||uploaded.filename!==file.filename)throw new Error('Artifact upload differs');
          staged.set(key,uploaded.id);
          ids.push(uploaded.id);
        }
        return ids;
      };
      const result = await this.executor.execute(
        work,
        controller.signal,
        async (text) => {
          pendingDelta += text;
          await flush();
        },
        (id) => this.download(work, id, controller.signal),
        async report=>{if(work.features?.includes('work-status')&&reportCount++<120)await event({type:'work_status',...report,summary:publicWorkSummary(report.summary.replaceAll(readSecret(this.config.credentialFile),'[redacted]'))});},
        async (approvalId,payloadHash)=>{
          if(!work.features?.includes('action-approvals')||controller.signal.aborted)return false;
          // Never retry an uncertain consumption response. No confirmed grant means no execution.
          try {const response=await this.request('/v1/runs/'+work.lease.runId+'/consume-approval',{approvalId,payloadHash,fencingToken:work.lease.fencingToken},controller.signal);return (response as {ok?:unknown})?.ok===true&&!controller.signal.aborted;}catch{return false;}
        },
        async (question,signal)=>{
          const cancelled:StepAnswer={status:'cancelled',optionId:null},lapsed:StepAnswer={status:'lapsed',optionId:null};
          if(!work.features?.includes('step-approvals')||controller.signal.aborted)return cancelled;
          const both=AbortSignal.any([signal,controller.signal]),fencingToken=work.lease.fencingToken;
          const path='/v1/runs/'+work.lease.runId+'/step-approvals';
          const {requestedAt, facts, recheck, waiting, ...request}=question;
          const clock=work.features.includes('step-clock');
          const readState=(value:unknown)=>{
            const state=StepApprovalState.parse(value);
            // Re-arm immediately, even if the original turn ends before the next heartbeat.
            if(clock && state.deadlineAt){deadline=Date.parse(state.deadlineAt);arm();}
            return state;
          };
          let id:string|undefined;
          // Nobody can use an answer any more: close the request before the owner gives one. A server without this
          // refuses it and closes the request with the turn.
          const lapse=async()=>{
            if(!id||controller.signal.aborted)return;
            await this.retry(path+'/'+id,{fencingToken,lapsed:true},controller.signal).then(readState).catch(()=>{});
          };
          // Any failure reads as "not approved": the step never runs on an uncertain answer.
          try {
            const secret=readSecret(this.config.credentialFile),hide=(text:string)=>text.replaceAll(secret,'[redacted]');
            // Not aborted with the agent's request: the server may have stored it, and then it has to be closed.
            const body={fencingToken,...request,...(clock ? {requestedAt} : {}),title:hide(question.title),detail:hide(question.detail),
              ...facts && work.features.includes('step-rules') ? {facts:{...facts,target:facts.target && hide(facts.target),agentReason:facts.agentReason && hide(facts.agentReason)}} : {}};
            let state=readState(await this.retry(path,body,controller.signal));
            if(state.recheck){
              if(!recheck || !await recheck() || both.aborted)return cancelled;
              // The second POST consumes this one request. Never retry an uncertain answer.
              state=readState(await this.request(path,{...body,use:state.recheck},both));
              if(state.recheck)return cancelled;
            }
            id=state.id;
            if(state.status==='pending')await waiting?.();
            while(state.status==='pending'){
              both.throwIfAborted();
              const delay=state.expiresAt ? Math.max(1,Math.min(2000,Date.parse(state.expiresAt)-Date.now())) : 2000;
              await new Promise<void>((resolve,reject)=>{
                const abort=()=>{clearTimeout(timer);reject(new Error('aborted'));};
                const timer=setTimeout(()=>{both.removeEventListener('abort',abort);resolve();},delay);
                both.addEventListener('abort',abort,{once:true});
              });
              state=readState(await this.retry(path+'/'+state.id,{fencingToken},both));
            }
            if(controller.signal.aborted)return cancelled;
            if(signal.aborted || (state.status==='selected' && state.expiresAt && Date.now()>=Date.parse(state.expiresAt)
              && question.options.some(o=>o.optionId===state.optionId && o.kind.startsWith('allow')))){await lapse();return lapsed;}
            return {status:state.status,optionId:state.optionId,...state.refusal ? {refusal:state.refusal} : {}};
          } catch {
            if(controller.signal.aborted)return cancelled;
            await lapse();return lapsed;
          }
        },
        async (result, files=[])=>{
          if(!work.features?.includes('dispatch')||!work.task?.work||controller.signal.aborted)return 'work_turn_unavailable';
          if ('outputs' in result && result.outputs.some(o=>o.kind==='attachment')) await uploadFiles(files);
          let outcome:string|null=null;
          // A rejected result consumes no event sequence, so the agent can correct it within the turn.
          const next=eventQueue.then(async()=>{
            try {await apply(whileLeased(()=>this.retry('/v1/runs/'+work.lease.runId+'/events',{...fences,sequence:sequence+1,event:{type:'turn_result',result}},controller.signal)));sequence++;}
            catch(error){if(error instanceof ProtocolError&&error.status>=400&&error.status<500){outcome=error.problem?`${error.code}: ${error.problem}. Correct the result and submit again`:error.code??'turn_result_rejected';return;}throw error;}
          });
          eventQueue=next;void next.catch(()=>controller.abort('connection_lost'));
          await next;return outcome;
        },
        channel,
      );
      finished=true;
      if(!result.text)throw new Error('Agent returned no public reply');
      await flush(true);
      if (trailing) { clearTimeout(trailing); trailing = undefined; }
      await eventQueue;
      if (controller.signal.aborted) throw new Error('Cancelled');
      const attachmentIds = await uploadFiles(result.files);
      completion = CompletePost.parse({
        ...fences,
        status: 'succeeded',
        text: result.text,
        nativeSession: result.nativeSession,
        resumed: result.resumed,
        usage: result.usage,
        replyRequests: result.replyRequests,
        ...(work.features?.includes('task-handoff') && result.handoffs?.length ? {handoffs:result.handoffs} : {}),
        ...(work.features?.includes('governance-decisions') && result.decisions?.length ? {decisions:result.decisions} : {}),
        ...(work.features?.includes('action-approvals') && result.approval ? {approval:result.approval} : {}),
        attachmentIds,
      });
    } catch (error) {
      // v0.4.2: the log and the server get the same thing: a documented code and the reason Synauta
      // words from it. Error text can carry turn content, paths or credentials, so it is neither
      // logged nor sent.
      const classified = classifyFailure(error, controller.signal.aborted ? String(controller.signal.reason) : undefined);
      // Only a report that validates is logged or sent; anything else becomes the fixed code `other`.
      let report = classified ? parseFailureReport(classified) ?? {code: 'other' as const} : null;
      // Older servers reject unknown codes on both the event and the terminal completion.
      if (!work.features?.includes('work-failures')) {
        if (report?.code === 'unsupported_model') report = {code: 'agent_unavailable'};
        if (report?.code === 'room_tools_start_failed') report = {code: 'adapter_failed'};
      }
      if (report && !controller.signal.aborted) console.error(`Reply ${work.lease.runId.slice(0, 8)} failed: ${report.code} (${failureReason(report)}).`);
      const reports = work.features?.includes('failure-reports') === true;
      // Sent as an event first, so the server keeps it even if this connector exits before completing.
      if (report && reports) await reportFailure(report);
      completion = CompletePost.parse({
        ...fences,
        status: controller.signal.aborted && ['runner_stopped','server_cancelled'].includes(String(controller.signal.reason)) ? 'cancelled' : 'failed',
        errorCode: controller.signal.aborted ? String(controller.signal.reason) : 'adapter_failed',
        ...(report && reports ? {failure: report} : report && this.recoversClaims ? {errorDetail: failureReason(report)} : {}),
      });
    } finally {
      clearInterval(heartbeat);
      if (timeout) clearTimeout(timeout);
      if (trailing) clearTimeout(trailing);
      this.active.delete(work.lease.runId);
    }
    const stopped=this.executor.quiescent?.(work)===true;
    if(work.features?.includes('concurrent-execution')||work.features?.includes('action-approvals'))completion.quiescent=!entered||finished||stopped;
    return completion;
  }
  async activity(status:string,request?:string) {
    await mkdir(this.config.stateDirectory,{recursive:true,mode:0o700});
    const file=join(this.config.stateDirectory,'activity.json');await writeFile(file+'.tmp',JSON.stringify({status,pid:process.pid,version:BUILD_INFO.version,request,at:new Date().toISOString()}),{mode:0o600});await rename(file+'.tmp',file);
  }
  private reported='';
  private problem(error:unknown){
    const message=connectionProblem(error,this.config);
    if(message!==this.reported){console.error(message);this.reported=message;}
  }
  private connected(){if(this.reported){console.error('Connected to Synauta.');this.reported='';}}
  async run() {
    for(let failures=0;!this.stopping;failures++){
      try{await this.register();this.connected();break;}
      catch(error){
        if(error instanceof ProtocolError&&error.unsupported){this.stop();throw error;}
        if(this.stopping)break;
        this.problem(error);
        // Keep retrying: a restored credential or network recovers without a restart.
        await new Promise(resolve=>setTimeout(resolve,Math.min(2000*2**Math.min(failures,4),30000)));
      }
    }
    if(this.stopping)return;
    await this.recover();
    let activityQueue=Promise.resolve();
    const activity=(status:string,request?:string)=>{activityQueue=activityQueue.then(()=>this.activity(status,request));return activityQueue;};
    const worker=async()=>{
      while(!this.stopping){
        try{
          const pause=await this.syncReadiness();
          if(pause){await activity(this.active.size||this.inFlight.size?'running':'paused',pause.token);await new Promise(resolve=>setTimeout(resolve,500));continue;}
          await activity('running');
          if(this.concurrent&&this.capacitySignature!==this.advertisedConcurrency())await this.register();
          await this.request('/v1/runners/'+this.runnerId+'/heartbeat',{runnerId:this.runnerId,leases:[],software:this.software},this.lifecycle.signal);
          this.connected();
          void this.updateNotice();
          if(!this.stopping)await this.once(20);
        }catch(error){
          if(error instanceof ProtocolError&&error.unsupported){this.stop();throw error;}
          if(this.stopping)break;
          this.problem(error);
          await new Promise(resolve=>setTimeout(resolve,2000));
        }
      }
    };
    const maintain=async()=>{
      while(!this.stopping){
        await new Promise<void>(resolve=>{const done=()=>{clearTimeout(timer);this.lifecycle.signal.removeEventListener('abort',done);resolve();};const timer=setTimeout(done,5000);this.lifecycle.signal.addEventListener('abort',done,{once:true});});
        if(!this.stopping){
          try{await this.syncReadiness();}catch(error){if(error instanceof ProtocolError&&error.unsupported){this.stop();throw error;}}
          // Recovery is retried on the next pass; one failure must not end the connection and its running turns.
          try{await this.recover();}catch(error){if(error instanceof ProtocolError&&error.unsupported){this.stop();throw error;}console.error(`Recovering saved runs failed: ${failureText(error)}. Retrying.`);}
        }
      }
    };
    // One loop per agent, up to the connector's limit. The server admits at most one question per agent at a time,
    // beside work only where setup confirmed it, and otherwise only while the agent has no work.
    const adviser=async()=>{
      while(!this.stopping&&this.advice&&this.executor.advise){
        let busy=false;
        try{busy=await this.advisorOnce();}
        catch(error){if(error instanceof ProtocolError&&error.unsupported){this.stop();throw error;}}
        if(!busy&&!this.stopping)await new Promise<void>(resolve=>{const done=()=>{clearTimeout(timer);this.lifecycle.signal.removeEventListener('abort',done);resolve();};const timer=setTimeout(done,3000);this.lifecycle.signal.addEventListener('abort',done,{once:true});});
      }
    };
    const advisers=Math.max(1,Math.min(this.config.instances.length,this.config.maximum??6));
    const outcomes=await Promise.allSettled([...Array.from({length:this.capacity},()=>worker()),...Array.from({length:advisers},()=>adviser()),maintain()]);
    const failed=outcomes.find(r=>r.status==='rejected');if(failed?.status==='rejected')throw failed.reason;
  }
}

/** Why a journal could not be read, without its content: a system error code, or invalid JSON. */
function journalProblem(error: unknown) {
  const code = (error as NodeJS.ErrnoException).code;
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,40}$/.test(code) ? code : error instanceof SyntaxError ? 'invalid JSON' : 'unreadable';
}
/** One line naming an error and its causes, without message content. */
export function failureText(error: unknown): string {
  const parts: string[] = [];
  for (let current = error, depth = 0; current && depth < 4; depth++) {
    const value = current as {message?: unknown; code?: unknown; data?: unknown; cause?: unknown};
    const text = typeof value.message === 'string' ? value.message : String(current);
    parts.push(text.split('\n')[0]!.slice(0, 200) + (value.code !== undefined ? ` (${String(value.code)})` : ''));
    current = value.cause;
  }
  return parts.join(' ← ') || 'unknown error';
}
