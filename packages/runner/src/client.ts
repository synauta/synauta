// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import {
  ClaimResponse,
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
  publicWorkSummary,
} from '@synauta/contracts';
import type { z } from 'zod';
import type { Config } from './config.js';
import {hostname, homedir} from 'node:os';
import {UpdateChecker} from '@synauta/contracts/updates';
import {BUILD_INFO, RUNNER_POLICY, RunnerSoftware, SoftwareVersion, ProtocolRange, upgradeCommand} from '@synauta/contracts';
import {activeUpgrade} from './upgrade-state.js';
import {currentInstallMethod} from './installation.js';
import { readSecret } from './config.js';
export class ProtocolError extends Error {
  constructor(readonly status: number, message='Runner request rejected', readonly unsupported=false) {
    super(message);
  }
}
export type AdapterResult = {
  text: string;
  nativeSession: { id: string } | null;
  resumed: boolean;
  usage: Completion['usage'];
  replyRequests: Completion['replyRequests'];
  handoffs?: Completion['handoffs'];
  files: { filename: string; bytes: Uint8Array; uploadKey?:string }[];
};
export interface Executor {
  features?(): Feature[];
  capabilities(instanceId: string): z.infer<typeof Capabilities>;
  execute(
    work: RemoteWork,
    signal: AbortSignal,
    emit: (text: string) => Promise<void>,
    download: (attachmentId: string) => Promise<Uint8Array>,
    report?: (report:WorkReportInput)=>Promise<void>,
  ): Promise<AdapterResult>;
}
export class RunnerClient {
  private runnerId = '';
  private reportsSoftware = false;
  private software = RunnerSoftware.parse({version:BUILD_INFO.version,commit:BUILD_INFO.commit,buildTime:BUILD_INFO.buildTime,host:hostname().slice(0,253),protocol:RUNNER_POLICY.protocol,installMethod:currentInstallMethod()});
  private readonly updates = new UpdateChecker(join(process.env.SYNAUTA_UPDATE_CACHE_DIR ?? join(homedir(),'.cache','synauta'),'npm.json'),'npm');
  private nextUpdateCheck = 0;
  private async updateNotice() {
    if(Date.now()<this.nextUpdateCheck)return;
    this.nextUpdateCheck=Date.now()+3600000;
    const result=await this.updates.check();this.software.latestStable=result.latestVersion;
    const notice=await this.updates.notice();if(notice)console.error(notice);
  }
  private active: AbortController | undefined;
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
      const error=await response.json().catch(()=>null) as {error?:string;minimumVersion?:string;protocol?:{min:number;max:number}}|null;
      if(error?.error==='runner_unsupported' && response.status===409){
        const minimum=SoftwareVersion.safeParse(error.minimumVersion),protocol=ProtocolRange.safeParse(error.protocol);
        throw new ProtocolError(409,`This server requires Synauta ${minimum.success?minimum.data:'a newer version'} and runner protocol ${protocol.success?'v'+protocol.data.min+'–v'+protocol.data.max:'supported by this server'}. Upgrade: ${upgradeCommand(currentInstallMethod())}. Restart the connector afterward.`,true);
      }
      throw new ProtocolError(response.status);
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
    const features=this.executor.features?.() ?? [];
    const registration = {
        protocol: 'v1' as const,
        instances: this.config.instances.map((i) => ({
          id: i.id,
          capabilities: this.executor.capabilities(i.id),
        })),
        repositoryBindings: [],
    };
    let data:unknown;
    const withFeatures={...registration,...(features.length?{features}:{})};
    const modern={...registration,features:[...new Set([...features,'execution-timing'])],software:this.software};
    // Negotiate only schema incompatibility. Never hide authentication or policy errors.
    const variants=[modern,{...withFeatures,software:this.software},withFeatures,registration];
    for(let i=0;i<variants.length;i++) {
      try {data=await this.retry('/v1/runners/register',variants[i]);break;}
      catch(error) {if(!(error instanceof ProtocolError) || error.status!==400 || i===variants.length-1)throw error;}
    }
    const response=RunnerRegistered.parse(data);
    this.runnerId = response.runner.id;
    this.reportsSoftware = Boolean(response.runner.software);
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
    this.active?.abort('runner_stopped');
  }
  async recover() {
    await mkdir(this.config.stateDirectory, { recursive: true, mode: 0o700 });
    let pending: Completion;
    try {
      pending = CompletePost.parse(
        JSON.parse(
          await readFile(
            join(this.config.stateDirectory, 'completion.json'),
            'utf8',
          ),
        ),
      );
    } catch {
      return;
    }
    // Re-send only the persisted terminal result. Never invoke an adapter again on reconnect.
    try {
      await this.retry('/v1/runs/' + pending.runId + '/complete', pending);
    } catch (error) {
      if (
        !(error instanceof ProtocolError && [404, 409].includes(error.status))
      )
        throw error;
    }
    await writeFile(
      join(this.config.stateDirectory, 'completion.json'),
      'null\n',
      { mode: 0o600 },
    );
  }
  async once(waitSeconds = 0) {
    const requestId = randomUUID();
    const reply = ClaimResponse.parse(
      await this.retry(
        '/v1/runs/claim',
        {
          runnerId: this.runnerId,
          requestId,
          waitSeconds,
        },
        this.lifecycle.signal,
      ),
    );
    if (!reply.work) return false;
    const work = reply.work;
    const controller = new AbortController();
    this.active = controller;
    if (this.stopping) controller.abort('runner_stopped');
    else if (reply.cancellations.includes(work.lease.runId)) controller.abort('server_cancelled');
    let sequence = 0;
    let completion: Completion;
    let heartbeatBusy = false;
    const fences = {
      runId: work.lease.runId,
      fencingToken: work.lease.fencingToken,
    };
    const apply = (response: unknown) => {
      const control = RunnerControl.parse(response);
      if (control.cancellations.includes(work.lease.runId)) controller.abort('server_cancelled');
    };
    const heartbeat = setInterval(() => {
      if (heartbeatBusy) return;
      heartbeatBusy = true;
      void this.retry('/v1/runners/' + this.runnerId + '/heartbeat', {
        runnerId: this.runnerId,
        ...(this.reportsSoftware?{software:this.software}:{}),
        leases: [fences],
      })
        .then(apply)
        .catch(() => controller.abort('connection_lost'))
        .finally(() => {
          heartbeatBusy = false;
        });
    }, 15000);
    const timeout = setTimeout(
      () => controller.abort(work.deadlineReason ?? 'run_timeout'),
      Math.max(1, Date.parse(work.deadlineAt) - Date.now()),
    );
    let eventQueue=Promise.resolve(),eventsUnavailable=false;let reportCount=0;
    const event=(value:z.infer<typeof RunEvent>)=> {
      const next=eventQueue.then(async()=>{
        if(eventsUnavailable)return;
        try {apply(await this.retry('/v1/runs/'+work.lease.runId+'/events',{...fences,sequence:++sequence,event:value},controller.signal));}
        catch(error){if(value.type!=='work_status')throw error;eventsUnavailable=true;}
      });
      eventQueue=next;void next.catch(()=>controller.abort('connection_lost'));return next;
    };
    let pendingDelta = '';
    let lastDelta = 0;
    const flush = async (force = false) => {
      if (
        !pendingDelta ||
        (!force && Date.now() - lastDelta < 250 && pendingDelta.length < 4096)
      )
        return;
      const text = pendingDelta;
      pendingDelta = '';
      lastDelta = Date.now();
      await event({type:'delta',text});
    };
    try {
      if (controller.signal.aborted) throw new Error('Cancelled');
      const result = await this.executor.execute(
        work,
        controller.signal,
        async (text) => {
          pendingDelta += text;
          await flush();
        },
        (id) => this.download(work, id, controller.signal),
        async report=>{if(work.features?.includes('work-status')&&reportCount++<120)await event({type:'work_status',...report,summary:publicWorkSummary(report.summary.replaceAll(readSecret(this.config.credentialFile),'[redacted]'))});},
      );
      await flush(true);
      await eventQueue;
      if (controller.signal.aborted) throw new Error('Cancelled');
      const attachmentIds: string[] = [];
      if(result.files.length>8||result.files.reduce((n,f)=>n+f.bytes.length,0)>20*1024*1024)throw new Error('Artifact limit exceeded');
      for (const file of result.files) {
        const key = file.uploadKey ?? randomUUID();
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
        attachmentIds.push(uploaded.id);
      }
      completion = CompletePost.parse({
        ...fences,
        status: 'succeeded',
        text: result.text,
        nativeSession: result.nativeSession,
        resumed: result.resumed,
        usage: result.usage,
        replyRequests: result.replyRequests,
        ...(work.features?.includes('task-handoff') && result.handoffs?.length ? {handoffs:result.handoffs} : {}),
        attachmentIds,
      });
    } catch {
      completion = CompletePost.parse({
        ...fences,
        status: controller.signal.aborted && ['runner_stopped','server_cancelled'].includes(String(controller.signal.reason)) ? 'cancelled' : 'failed',
        errorCode: controller.signal.aborted ? String(controller.signal.reason) : 'adapter_failed',
      });
    } finally {
      clearInterval(heartbeat);
      clearTimeout(timeout);
      this.active = undefined;
    }
    const path = join(this.config.stateDirectory, 'completion.json');
    await mkdir(this.config.stateDirectory, { recursive: true, mode: 0o700 });
    await writeFile(path + '.tmp', JSON.stringify(completion), { mode: 0o600 });
    await rename(path + '.tmp', path);
    await this.retry('/v1/runs/' + work.lease.runId + '/complete', completion);
    await writeFile(path, 'null\n', { mode: 0o600 });
    return true;
  }
  async activity(status:string,request?:string) {
    await mkdir(this.config.stateDirectory,{recursive:true,mode:0o700});
    const file=join(this.config.stateDirectory,'activity.json');await writeFile(file+'.tmp',JSON.stringify({status,pid:process.pid,version:BUILD_INFO.version,request,at:new Date().toISOString()}),{mode:0o600});await rename(file+'.tmp',file);
  }
  async run() {
    let registered = false;
    while (!this.stopping) {
      try {
        const pause=await activeUpgrade(this.config.stateDirectory);
        if(pause){await this.activity('paused',pause.token);await new Promise(resolve=>setTimeout(resolve,500));continue;}
        await this.activity('running');
        if (!registered) {
          await this.register();
          registered = true;
        }
        await this.recover();
        await this.request(
          '/v1/runners/' + this.runnerId + '/heartbeat',
          { runnerId: this.runnerId, leases: [], ...(this.reportsSoftware?{software:this.software}:{}) },
          this.lifecycle.signal,
        );
        void this.updateNotice();
        if (!this.stopping) await this.once(20);
      } catch(error) {
        if(error instanceof ProtocolError && error.unsupported){this.stop();throw error;}
        if (this.stopping) break;
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
    }
  }
}
