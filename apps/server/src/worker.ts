import type { ParticipantAdapter } from '@synauta/contracts';
import { OpenAICompatibleAdapter, ModelError } from './model-adapter.js';
import type { Providers } from './providers.js';
import type { RoomStore } from './store.js';
import type { ClaimedRun, RunOutcome } from './store.js';
import { DomainError } from './errors.js';
import { attachmentContent } from './attachment-context.js';
import type { AttachmentService } from './attachments.js';
import { RunStreams } from './live.js';

export type AdapterFactory = (claim: ClaimedRun) => ParticipantAdapter | Promise<ParticipantAdapter>;
export class ModelWorker {
  private timer: ReturnType<typeof setInterval> | undefined;
  private polling = false;
  private stopped = false;
  private readonly active = new Map<string, {controller: AbortController; promise: Promise<void>}>();
  constructor(private readonly store: RoomStore, private readonly factory: AdapterFactory, private readonly concurrency = 4, private readonly leaseSeconds = 30, readonly streams = new RunStreams()) {}
  start() {
    this.timer = setInterval(() => { void this.tick(); }, 250);
    void this.tick();
  }
  async tick() {
    if (this.polling || this.stopped) return;
    this.polling = true;
    try {
      await this.store.recoverExpired();
      while (!this.stopped && this.active.size < this.concurrency) {
        const claim = await this.store.claim(this.leaseSeconds);
        if (!claim) break;
        if (this.stopped) { await this.store.finish(claim, {status: 'interrupted', errorCode: 'worker_stopped'}); break; }
        const controller = new AbortController();
        const promise = this.execute(claim, controller).finally(() => this.active.delete(claim.run.id));
        this.active.set(claim.run.id, {controller, promise});
      }
    } catch { /* Database outages leave durable work queued; no blind external retries. */ }
    finally { this.polling = false; }
  }
  private async execute(claim: ClaimedRun, controller: AbortController) {
    let timedOut = false;
    let leaseLost = false;
    let ownerStopped = false;
    let checkingControl = false;
    const control = setInterval(() => {
      if (checkingControl) return;
      checkingControl = true;
      void this.store.cancellationRequested(claim).then(stop => { if (stop) { ownerStopped = true; controller.abort(); } }).catch(() => {}).finally(() => { checkingControl = false; });
    }, 250);
    const timeout = setTimeout(() => { timedOut = true; controller.abort(); }, claim.limits.maxRunSeconds * 1000);
    const renew = setInterval(() => {
      void this.store.renew(claim, this.leaseSeconds).then(valid => { if (!valid) { leaseLost = true; controller.abort(); } }).catch(() => { leaseLost = true; controller.abort(); });
    }, Math.max(100, this.leaseSeconds * 1000 / 3));
    let outcome: RunOutcome;
    let text: string | undefined;
    let usage: RunOutcome['usage'];
    const replyRequests: NonNullable<RunOutcome['replyRequests']> = [];
    try {
      const adapter = await this.factory(claim);
      await adapter.start({roomId: claim.run.roomId, participantId: claim.run.participantId});
      for await (const event of adapter.run({
        runId: claim.run.id, roomId: claim.run.roomId, participantId: claim.run.participantId, idempotencyKey: claim.run.id,
        context: {fromSeq: claim.context.fromSeq, uptoSeq: claim.context.uptoSeq},
        messages: claim.context.messages.map(m => ({seq: m.seq, author: m.author, body: m.body})),
        maxOutputTokens: claim.limits.maxOutputTokens, repositoryBindingId: null
      }, controller.signal)) {
        if (event.type === 'final') text = event.text;
        if (event.type === 'delta') this.streams.append(claim.run.roomId, claim.run.id, event.text);
        if (event.type === 'request_reply' && claim.collaborative && replyRequests.length < 16) replyRequests.push(event);
        if (event.type === 'usage') usage = {inputTokens: event.usage.inputTokens ?? usage?.inputTokens ?? null, outputTokens: event.usage.outputTokens ?? usage?.outputTokens ?? null, costUsd: event.usage.costUsd ?? usage?.costUsd ?? null};
        if (event.type === 'error') throw new ModelError('model_unavailable');
        // Structured requests and text mentions from models never dispatch in human-only mode.
      }
      if (!text) throw new ModelError('model_response_invalid');
      if (text.length > 65536) throw new ModelError('model_response_too_large');
      if (usage?.outputTokens != null && usage.outputTokens > claim.limits.maxOutputTokens) throw new ModelError('output_limit_exceeded');
      if (usage?.inputTokens != null && usage.inputTokens > claim.limits.maxInputTokens) throw new ModelError('input_limit_exceeded');
      if (controller.signal.aborted) throw new ModelError('model_cancelled');
      outcome = {status: 'succeeded', text, replyRequests, ...(usage ? {usage} : {})};
    } catch (error) {
      const interrupted = this.stopped || leaseLost;
      const code = this.stopped ? 'worker_stopped' : leaseLost ? 'lease_lost' : timedOut ? 'run_timeout' : error instanceof ModelError ? error.code : 'model_unavailable';
      outcome = {status: ownerStopped ? 'cancelled' : interrupted ? 'interrupted' : 'failed', errorCode: code, ...(text ? {text} : {}), ...(usage ? {usage} : {})};
    } finally { clearTimeout(timeout); clearInterval(renew); clearInterval(control); }
    try { await this.store.finish(claim, outcome); }
    catch { /* A failed final commit leaves a lease to expire, never a replayable success. */ }
    finally { this.streams.finish(claim.run.id); }
  }
  async stop() {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    for (const {controller} of this.active.values()) controller.abort();
    while (this.polling) await new Promise(resolve => setTimeout(resolve, 20));
    await Promise.all([...this.active.values()].map(a => a.promise));
  }
}
export function modelFactory(providers: Providers, attachments?: AttachmentService): AdapterFactory {
  return async claim => {
    const provider = providers.get(claim.model.providerRef);
    if (!provider) throw new ModelError('provider_not_configured');
    let parts;
    try { parts = await attachmentContent(claim.context, claim.model, claim.limits, attachments); } catch (error) { throw new ModelError(error instanceof DomainError ? error.code : 'attachment_unavailable'); }
    return new OpenAICompatibleAdapter(provider, claim.model.model, claim.handle, claim.context, fetch, claim.collaborative, {parts, imageInput: claim.model.imageInput, fileInput: claim.model.fileInput});
  };
}
