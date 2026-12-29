// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import type { SubmitResult } from '@synauta/runner';
import { signInFallbackProblem } from '@synauta/contracts';
import { EventEmitter, once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { containsPrivate, redactPrivate } from './environment.js';
import { AttachError, readAttachable, type AttachScope } from './attach.js';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { GrantUse, READY_ANSWERS_MAX, readyAnswersProblem, withoutAnswers, type GrantUseInput, COUNCIL_AGENDA_MAX_PAGES, ActionApprovalRequest, ActionPayload, canonicalActionJson, canonicalApprovalJson, ArtifactRequest, CouncilDecisionRequest, EntityId, HandoffRequest, ReplyRequest, TurnResult, approvalChecksProblem, briefingRequired, criteriaProblem, externalChecksProblem, proposalProblem, withoutBriefing, withoutExternalChecks, withoutIntegration, withoutFinishRecovery, withoutOutcomes, finishResultProblem, notApplicableProblem, pullRequestJob, checkNameKey, GITHUB_ACTIONS, type WorkflowFile, finishProblemIssue, signInResultProblem, signInStageProblem, EXTERNAL_CHECKS_MAX, outputsCredentialProblem, WorkReport, publicWorkSummary, type WorkReportInput, type Completion, type RemoteWork, type TurnResultInput } from '@synauta/contracts';

export const COUNCIL_ONLY = 'Only for Council tasks. Do the step; your program asks the owner.';

// A session-scoped local tool endpoint, not a general Synauta credential.
export class RoomTools {
  constructor(private readonly privateValues: string[] = []) {}
  // The harness can accept a session even if its MCP child failed to start.
  private readonly startup = new EventEmitter();
  initialized = false;
  check?: () => Promise<string>;
  async waitForInitialization(signal: AbortSignal) {
    if (!this.initialized) await once(this.startup, 'initialized', {signal});
  }
  private server: Server | undefined;
  private active: {useGrant:(grant: GrantUseInput)=>Promise<boolean>;guidance?:(take:boolean)=>string[];submitted:boolean;approval?:Completion['approval'];submit:SubmitResult;consume:(id:string,hash:string)=>Promise<boolean>;consumeAttempted:boolean;decisions:NonNullable<Completion['decisions']>;files:{filename:string;bytes:Buffer;uploadKey:string}[];fileBytes:number;report:(report:WorkReportInput)=>Promise<void>;reportCount:number;work: RemoteWork; requests: Completion['replyRequests']; handoffs: NonNullable<Completion['handoffs']>} | undefined;
  readonly token = randomBytes(32).toString('hex');
  /** Where attach_file may read from for the current agent (P4); unset means it is unavailable. */
  attach: AttachScope | undefined;
  /** Reads the workflow files of a commit from the agent's own clone (check-applicability); unset means it is unavailable. */
  workflows: ((checkout: string, revision: string, repository: string, scope: AttachScope) => Promise<WorkflowFile[]>) | undefined;
  /**
   * Fills in why each check reported as `not_applicable` does not run for this event, from its workflow there,
   * or says why that is not shown. What the agent wrote about it is dropped.
   */
  private async readApplicability(result: TurnResultInput, repository: string | undefined, checkout: string | undefined): Promise<string | null> {
    if (result.type !== 'ready_for_review' && result.type !== 'verdict') return null;
    const integration = result.type === 'ready_for_review' ? result.integration : null;
    const checks = result.externalChecks?.filter(c => c.status === 'not_applicable') ?? [];
    const instead = 'If its result is only missing, report "unavailable" with a summary';
    const cache = new Map<string, WorkflowFile[]>();
    for (const c of checks) {
      delete c.applicability;
      c.system ??= GITHUB_ACTIONS;
      if (checkNameKey(c.system) !== checkNameKey(GITHUB_ACTIONS)) continue;
      const output = result.outputs[c.output - 1];
      const pr = output?.kind === 'pull_request' && /^https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/pull\/[1-9][0-9]*\/?$/.exec(output.url);
      const repo = integration ? repository : pr && pr[1];
      const revision = c.revision?.toLowerCase();
      if (!repo || !revision || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(revision) || (integration && revision !== integration.integratedRevision)) continue;
      if (!this.attach || !this.workflows) return `"not_applicable" cannot be shown here. ${instead}`;
      const key = repo + ':' + revision;
      let files = cache.get(key);
      try {
        files ??= await this.workflows(checkout ?? '.', revision, repo, this.attach);
        cache.set(key, files);
      } catch (error) { return `the workflows of the reported commit could not be read: ${error instanceof AttachError ? error.message : 'Git failed'}. Give "checkout", the path of your clone that holds that commit. ${instead}`; }
      const found = pullRequestJob(files, c.name, integration ? 'push' : 'pull_request');
      if ('problem' in found) return `check "${c.name}" is not shown to ${integration ? 'run only for pull requests' : 'require manual dispatch'}: ${found.problem}. ${instead}`;
      c.applicability = found.applicability;
    }
    return null;
  }
  url = '';
  begin(work: RemoteWork,report:(report:WorkReportInput)=>Promise<void>=async()=>{},consume:(id:string,hash:string)=>Promise<boolean>=async()=>false,submit:SubmitResult=async()=>'work_turn_unavailable',
    /** Owner guidance not yet given to the agent; it rides on the next room tool response (P6). `take` marks it delivered. */
    guidance?:(take:boolean)=>string[], useGrant:(grant: GrantUseInput)=>Promise<boolean>=async()=>false) { this.heldReply=''; this.active = {useGrant,...guidance?{guidance}:{},submitted:false,work,consume,submit,consumeAttempted:false, decisions:[], requests: [], handoffs: [],report,reportCount:0,files:[],fileBytes:0}; }
  /** Whether the current work turn's result was recorded (P6). */
  submitted() { return this.active?.submitted === true; }
  /** The codes of sign-in requests this connector submitted (tool-sign-in): kept out of later replies and status. */
  private signInCodes = new Set<string>();
  /** Text without the sign-in codes this connector submitted (tool-sign-in). */
  redactSignIn(text: string) { for (const code of this.signInCodes) text = text.split(code).join('[sign-in code]'); return text; }
  /** Reply text not yet relayed because it may be the start of a submitted code (tool-sign-in). */
  private heldReply = '';
  /**
   * Streamed replies omit local values and submitted sign-in codes, including across chunks. The end of a chunk
   * that could begin a code is held until the next chunk shows whether it does, or until `final` releases it.
   */
  redactReply(text: string, final = false) {
    // On an issuance turn a link can be echoed before submit, even across chunks.
    // Keep it out of the public stream without retaining a second copy to match.
    if (this.active?.work.task?.work?.issueSignIn) return final ? 'See the sign-in card for the result.' : '';
    const all = redactPrivate(this.privateValues, this.redactSignIn(this.heldReply + text));
    let keep = 0;
    if (!final) for (const code of [...this.signInCodes, ...this.privateValues]) for (let n = Math.min(code.length - 1, all.length); n > keep; n--) if (all.endsWith(code.slice(0, n))) { keep = n; break; }
    this.heldReply = all.slice(all.length - keep);
    return all.slice(0, all.length - keep);
  }
  finish() {const result={...(this.active?.approval?{approval:this.active.approval}:{}),decisions:this.active?.decisions ?? [],replyRequests:this.active?.requests ?? [],handoffs:this.active?.handoffs ?? [],files:this.active?.files ?? []};this.active=undefined;return result;}
  async reportProgress(report:WorkReportInput) {
    const active=this.active;if(!active||!active.work.features?.includes('work-status')||active.reportCount>=120)return false;
    if (active.work.task?.work?.issueSignIn) report = {...report, summary: 'Preparing sign-in.'};
    if (this.privateValues.some(value => report.summary.includes(value))) return false;
    active.reportCount++;
    try {await active.report({state:report.state,summary:publicWorkSummary(this.redactSignIn(report.summary.replaceAll(this.token,'[redacted]')))});return true;}catch{return false;}
  }
  end() {return this.finish().replyRequests;}
  async start() {
    const server = createServer(async (req, res) => {
      let kind = '';
      try {
        const supplied = Buffer.from(req.headers.authorization ?? '');
        const expected = Buffer.from('Bearer ' + this.token);
        if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected) || req.headers.origin || req.method !== 'POST' || req.url !== '/request-reply') {
          res.writeHead(403).end(); return;
        }
        if (req.headers['x-synauta-mcp'] === 'initialized') {
          this.initialized = true;
          this.startup.emit('initialized');
          res.writeHead(204).end(); return;
        }
        if (req.headers['x-synauta-mcp'] === 'check' && this.check) {
          res.end(await this.check()); return;
        }
        const active = this.active;
        if (!active) {res.writeHead(409).end(); return;}
        // Owner guidance rides on this response, whatever the call was (P6); the agent sees it as part of the tool result.
        const send = res.end.bind(res) as (chunk?: string) => typeof res;
        res.end = ((chunk?: unknown) => {
          // After the result is recorded, guidance comes too late to change it: it stays undelivered.
          const texts = kind !== 'read_council_agenda' && this.active === active && !active.submitted ? active.guidance?.(true) ?? [] : [];
          if (!texts.length) return send(chunk as string | undefined);
          let body: Record<string, unknown> = {};
          try { const parsed: unknown = typeof chunk === 'string' && chunk ? JSON.parse(chunk) : {}; if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) body = parsed as Record<string, unknown>; } catch { /* Not JSON: send the guidance alone. */ }
          return send(JSON.stringify({...body, guidance: texts}));
        }) as typeof res.end;
        const chunks: Buffer[] = []; let length = 0;
        for await (const bytes of req) { length += bytes.length; if (length > (active.work.features?.includes('artifacts')?29*1024*1024:128*1024)) throw new Error(); chunks.push(bytes); }
        const value=z.union([z.strictObject({type:z.literal('use_standing_approval'),turnId:EntityId,grant:GrantUse}),z.strictObject({type:z.literal('submit_turn_result'),turnId:EntityId,result:TurnResult,checkout:z.string().min(1).max(2000).optional()}),z.strictObject({type:z.literal('read_council_agenda'),turnId:EntityId,page:z.number().int().min(0).max(COUNCIL_AGENDA_MAX_PAGES-1)}),ActionApprovalRequest.extend({type:z.literal('request_approval'),turnId:EntityId}),z.strictObject({type:z.literal('consume_approval'),turnId:EntityId,approvalId:EntityId,action:ActionPayload}),CouncilDecisionRequest.extend({type:z.literal('propose_decision'),turnId:EntityId}),ArtifactRequest.extend({type:z.literal('publish_artifact'),turnId:EntityId}),WorkReport.extend({type:z.literal('work_status'),turnId:EntityId}),ReplyRequest.extend({turnId:EntityId}),HandoffRequest.extend({type:z.literal('handoff_task'),turnId:EntityId}),z.strictObject({type:z.literal('attach_file'),turnId:EntityId,requestId:EntityId,path:z.string().min(1).max(4096),filename:ArtifactRequest.shape.filename.optional()})]).parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        kind=('type' in value?String(value.type):'request_reply');
        if(this.active!==active || value.turnId!==active.work.lease.runId)throw new Error();
        if ((value.type === 'request_approval' || value.type === 'consume_approval') && !active.work.task?.governance) {
          // A cached tool must return exactly this message. Leave guidance queued.
          res.writeHead(409, {'content-type': 'text/plain'});
          send(COUNCIL_ONLY);
          return;
        }
        // Never silently change a structured decision, handoff or work result.
        if (containsPrivate(this.privateValues, value)) throw new Error();
        if (value.type === 'use_standing_approval') {
          if (active.submitted || !active.work.features?.includes('standing-grants') || active.guidance?.(false).length ||
            !active.work.task?.work?.standingGrants?.some(g => JSON.stringify(GrantUse.parse(g)) === JSON.stringify(value.grant))) throw new Error();
          const ok = await active.useGrant(value.grant);
          res.writeHead(ok && this.active === active ? 200 : 409).end();
          return;
        }
        if(value.type==='submit_turn_result') {
          const turn=active.work.task?.work;
          if(!active.work.features?.includes('dispatch')||!turn)throw new Error();
          const fallback = turn.issueSignIn && signInFallbackProblem(value.result);
          if (fallback) {
            res.writeHead(409, {'content-type':'application/json'}).end(JSON.stringify({error: 'sign_in_invalid: ' + fallback}));
            return;
          }
          if (value.result.suggestion) {
            if (!active.work.features.includes('contitext-recording')) delete value.result.suggestion;
            else if (active.submitted || !active.work.context.contitext?.recording) {
              const error = active.submitted ? 'Only one suggestion per turn. The result is already recorded.' : 'Recording is off. Submit without a suggestion.';
              res.writeHead(409, {'content-type':'application/json'}).end(JSON.stringify({error}));
              return;
            }
          }
          // Ready answers reach only a server that negotiated them; there a question or blocker needs them.
          if(!active.work.features.includes('ready-answers'))value.result=withoutAnswers(value.result);
          const answers=active.work.features.includes('ready-answers')&&(value.result.type==='question'||value.result.type==='blocked')?readyAnswersProblem(value.result,turn.briefingLanguage?.tag??'en'):null;
          // Tell the agent why, within the same turn, so it can correct the result.
          const briefings=active.work.features?.includes('owner-briefing')&&Boolean(turn.briefingLanguage);
          // A result that can stop for the owner needs a briefing (P6). Without the feature the server cannot take one.
          const briefed=briefings?value.result:withoutBriefing(value.result) as typeof value.result;
          // Criteria and the newer output kinds reach only a server that negotiated them (P2); compatible outputs stay.
          const outcomes=active.work.features?.includes('criteria-status')?briefed:withoutOutcomes(briefed);
          // External checks reach only a server that negotiated them (Q2).
          const checked=active.work.features?.includes('external-checks')?outcomes:withoutExternalChecks(outcomes);
          // An integration reaches only a server that negotiated it (Q2).
          const integrated=active.work.features?.includes('finish-integration')?checked:withoutIntegration(checked);
          // A finish problem and a reconciled integration reach only a server that negotiated them (finish-recovery).
          const result=active.work.features?.includes('finish-recovery')?integrated:withoutFinishRecovery(integrated);
          // A finish with a target reports what it integrated where; the server checks again (Q2).
          const finish=result.type==='ready_for_review'&&turn.stage==='finish'&&turn.finish?finishResultProblem(turn.finish,result)
            // A stop that names a pushed commit is bound to the reviewed work (finish-recovery).
            :result.type==='blocked'&&result.finishProblem&&turn.stage==='finish'&&turn.finish?finishProblemIssue(turn.finish,result.finishProblem):null;
          // Outputs carry no credentials (Q2); the server checks again.
          const secret=(result.type==='ready_for_review'||result.type==='verdict'||result.type==='lead')?outputsCredentialProblem(result.outputs):null;
          // A planner's proposal or a maker's split is checked here too, so the agent learns what to correct (P1).
          const proposal=(result.type==='proposal'||result.type==='split'||result.type==='lead')&&turn.planning?proposalProblem(result.items,{participants:turn.planning.participants,existing:turn.planning.items.map(i=>i.id),room:turn.planning.room}):null;
          // A verdict gives every acceptance criterion a status and reason (P2).
          const criteria=result.type==='verdict'&&active.work.features?.includes('criteria-status')?criteriaProblem(result.criteria??[],turn.acceptance.length,result.verdict):null;
          // Each external check is about one of the result's outputs, with a summary when it fails (Q2).
          const known=active.work.features?.includes('check-applicability');
          const unshown=!known&&(result.type==='ready_for_review'||result.type==='verdict')&&result.externalChecks?.some(c=>c.status==='not_applicable')?'"not_applicable" is not known to this server: report "unavailable" with a summary'
            :known ? await this.readApplicability(result,turn.finish?.target.repository,value.checkout) : null;
          if(this.active!==active)throw new Error();
          const checks=unshown??((result.type==='ready_for_review'||result.type==='verdict')&&result.externalChecks?externalChecksProblem(result.outputs,result.externalChecks)
            // Keep event exclusions scoped to the correct output.
            ??notApplicableProblem(turn.stage==='finish'?turn.finish??null:null,result)
            // Only a finish may report more than EXTERNAL_CHECKS_MAX checks: every required check and failure fits (finish-recovery).
            ??(result.externalChecks.length>EXTERNAL_CHECKS_MAX&&!(turn.stage==='finish'&&turn.finish&&active.work.features?.includes('finish-recovery'))?`at most ${EXTERNAL_CHECKS_MAX} external checks in one result`:null):null);
          // An approval cannot stand while a required check is known to fail (Q2); the server checks again.
          const gate=result.type==='verdict'&&turn.checks?approvalChecksProblem(result,turn.checks.failing,turn.checks.notRequired):null;
          // A sign-in request carries only what the tool shows in public (tool-sign-in); the server checks again.
          const signIn=result.type==='sign_in'?signInStageProblem(result.signIn,turn.issueSignIn,Boolean(active.work.features?.includes('sign-in-on-open')))??signInResultProblem(result):null;
          const error=!turn.allowedResults.includes(result.type)?`result_not_allowed_for_stage: use ${turn.allowedResults.join(', ')}`
            :briefings&&!result.briefing&&briefingRequired(turn.stage,result.type)?`briefing_required: add "briefing" with done, problems, decision and next, written for the owner in ${turn.briefingLanguage!.name}, then submit again`
            :answers?`answers_invalid: ${answers}. Write them for the owner in ${turn.briefingLanguage?.name??'English'}, then submit again`
            :proposal?`proposal_invalid: ${proposal}. Correct the items and submit again`
            :criteria?`criteria_invalid: ${criteria}. Add "criteria" with, for each acceptance criterion by number, a status (met, not_met or not_checked) and a short reason, then submit again`
            :checks?`external_checks_invalid: ${checks}. Correct "externalChecks", then submit again`
            :gate?`work_checks_failing: ${gate}`
            :secret?`outputs_invalid: ${secret}. Correct "outputs", then submit again`
            :signIn?`sign_in_invalid: ${signIn}. Correct "signIn", then submit again`
            :finish?(result.type==='blocked'?`finish_problem_invalid: ${finish}. Correct "finishProblem", then submit again`:`finish_result_invalid: ${finish}. Correct "integration" or "externalChecks", then submit again`)
            // Guidance the agent has not seen yet comes first, with this response, so the result can take it into account.
            :active.guidance?.(false).length?'guidance_pending: the owner added guidance while you worked; it follows below. Take it into account, then submit the result again'
            :await active.submit(result, active.files.slice());
          if (error === 'output_attachment_unavailable') {
            res.writeHead(409,{'content-type':'application/json'}).end(JSON.stringify({error:
              'Unknown attachment. Use the requestId of a file queued this turn or the ID of an attached room file, then submit again.'}));
            return;
          }
          if(!error)active.submitted=true;
          if(!error&&result.type==='sign_in'&&result.signIn.code)this.signInCodes.add(result.signIn.code);
          res.writeHead(error?409:200,{'content-type':'application/json'}).end(JSON.stringify(error?{error}:{recorded:true}));return;
        }
        if(value.type==='read_council_agenda') {
          const pages=active.work.task?.governance?.agendaPages;
          if(!active.work.features?.includes('governance-decisions')||!pages||value.page>=pages.length)throw new Error();
          res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({page:value.page,totalPages:pages.length,content:pages[value.page],nextPage:value.page+1<pages.length?value.page+1:null}));return;
        }
        if(value.type==='request_approval') {
          if(!active.work.features?.includes('action-approvals')||active.requests.length||active.handoffs.length||active.decisions.length)throw new Error();
          const {turnId:_turn,type:_type,...approval}=value;void _turn;void _type;
          if(active.approval&&canonicalApprovalJson(active.approval)!==canonicalApprovalJson(approval))throw new Error();
          active.approval=approval;
          res.writeHead(200,{'content-type':'application/json'}).end('{"queued":true}');return;
        }
        if(value.type==='consume_approval') {
          const continuation=active.work.task?.approval,hash=createHash('sha256').update(canonicalActionJson(value.action)).digest('hex');
          if(!active.work.features?.includes('action-approvals')||!continuation||active.approval||active.consumeAttempted||continuation.approvalId!==value.approvalId||continuation.payloadHash!==hash||continuation.status!=='approved'||Date.parse(continuation.expiresAt)<=Date.now())throw new Error();
          active.consumeAttempted=true;
          const granted=await active.consume(value.approvalId,hash);
          if(!granted||this.active!==active)throw new Error();
          res.writeHead(200,{'content-type':'application/json'}).end('{"granted":true}');return;
        }
        if(value.type==='propose_decision') {
          if(active.approval || !active.work.features?.includes('governance-decisions') || !active.work.task?.governance)throw new Error();
          const {turnId:_turn,type:_type,...decision}=value;void _turn;void _type;
          const prior=active.decisions.find(row=>row.requestId===decision.requestId);
          if(prior && JSON.stringify(prior)!==JSON.stringify(decision))throw new Error();
          if(!prior){if(active.decisions.length>=8)throw new Error();active.decisions.push(decision);}
          res.writeHead(200,{'content-type':'application/json'}).end('{"queued":true}');return;
        }
        if (active.work.task?.work?.issueSignIn && (value.type === 'publish_artifact' || value.type === 'attach_file')) {
          res.writeHead(409, {'content-type': 'application/json'}).end(JSON.stringify({error: 'Do not share files while issuing a sign-in.'}));
          return;
        }
        if(value.type==='publish_artifact') {
          if(!active.work.features?.includes('artifacts'))throw new Error();
          const bytes=Buffer.from(value.content,value.encoding==='base64'?'base64':'utf8');
          if(value.encoding==='base64'&&bytes.toString('base64')!==value.content)throw new Error();
          if(bytes.length>Math.min(20,active.work.limits.maxAttachmentMb)*1024*1024)throw new Error();
          const prior=active.files.find(f=>f.uploadKey===value.requestId);
          if(prior&&(prior.filename!==value.filename||!prior.bytes.equals(bytes)))throw new Error();
          if(!prior){if(active.files.length>=8||active.fileBytes+bytes.length>20*1024*1024)throw new Error();active.files.push({filename:value.filename,bytes,uploadKey:value.requestId});active.fileBytes+=bytes.length;}
          res.writeHead(200,{'content-type':'application/json'}).end('{"queued":true}');return;
        }
        if(value.type==='attach_file') {
          // A file the agent saved, such as a screenshot, shared by path from the folders it may share from (P4).
          if(!active.work.features?.includes('artifacts')||!this.attach)throw new Error();
          let file:{name:string;bytes:Buffer};
          try {file=await readAttachable(value.path,this.attach,Math.min(20,active.work.limits.maxAttachmentMb)*1024*1024);}
          catch(error){res.writeHead(409,{'content-type':'application/json'}).end(JSON.stringify({error:error instanceof AttachError?error.message:'the file cannot be read'}));return;}
          const named=ArtifactRequest.shape.filename.safeParse(value.filename??file.name);
          if(!named.success){res.writeHead(409,{'content-type':'application/json'}).end(JSON.stringify({error:'give a filename without folders or control characters'}));return;}
          const prior=active.files.find(f=>f.uploadKey===value.requestId);
          if(prior&&(prior.filename!==named.data||!prior.bytes.equals(file.bytes)))throw new Error();
          if(!prior){
            if(active.files.length>=8||active.fileBytes+file.bytes.length>20*1024*1024){res.writeHead(409,{'content-type':'application/json'}).end(JSON.stringify({error:'this turn already has eight files or 20 MB of attachments'}));return;}
            active.files.push({filename:named.data,bytes:file.bytes,uploadKey:value.requestId});active.fileBytes+=file.bytes.length;
          }
          res.writeHead(200,{'content-type':'application/json'}).end('{"queued":true}');return;
        }
        if(value.type==='work_status') {
          if(!await this.reportProgress(value))throw new Error();
          res.writeHead(200,{'content-type':'application/json'}).end('{"reported":true}');return;
        }
        if(active.approval || !active.work.collaborative || value.target===active.work.handle || !active.work.context.participants?.includes(value.target))throw new Error();
        if(value.type==='request_reply') {
          if(active.requests.length>=16)throw new Error();
          const {turnId: _turn,...reply}=value;void _turn;active.requests.push(reply);
        } else {
          if(!active.work.features?.includes('task-handoff') || !active.work.task)throw new Error();
          const {turnId: _turn,type: _type,...handoff}=value;void _turn;void _type;
          const prior=active.handoffs.find(h=>h.requestId===handoff.requestId);
          if(prior && JSON.stringify(prior)!==JSON.stringify(handoff))throw new Error();
          if(!prior){if(active.handoffs.length>=4)throw new Error();active.handoffs.push(handoff);}
        }
        res.writeHead(200, {'content-type': 'application/json'}).end('{"queued":true}');
      } catch (error) {
        if (error instanceof z.ZodError && error.message.includes('suggestion')) {
          res.writeHead(400, {'content-type':'application/json'}).end(JSON.stringify({error:'Use at most one suggestion per turn, with kind decision or question and text of 1 to 1000 characters.'}));
          return;
        }
        if (error instanceof z.ZodError && /"(?:answers|ask|steps)"/.test(error.message)) {
          res.writeHead(400, {'content-type':'application/json'}).end(JSON.stringify({error:`answers_invalid: a question or blocker has "ask" (one line, at most 300 characters), "answers" (one to ${READY_ANSWERS_MAX}, each with "label" of at most 60 characters, "text" of at most 2000 and optional "recommended": true) and optional "steps" (one to six lines). Correct them, then submit again`}));
          return;
        }
        if (!res.headersSent) res.writeHead(400);
        res.end();
      }
    });
    server.requestTimeout = 5000; server.headersTimeout = 5000;
    await new Promise<void>((accept, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', accept); });
    this.server = server;
    const address = server.address(); if (!address || typeof address === 'string') throw new Error('Room tools unavailable');
    this.url = `http://127.0.0.1:${address.port}/request-reply`;
  }
  async close() {
    this.active = undefined;
    if (this.server) {
      this.server.closeAllConnections();
      await new Promise<void>((accept) => this.server!.close(() => accept()));
    }
  }
}
