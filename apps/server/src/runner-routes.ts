// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import {
  EntityId,
  AdvisorJob, AdvisorReply, AttachmentView,
  Claim,
  ClaimResponse,
  CompletePost,
  EventPost,
  ErrorResponse,
  Heartbeat,
  IdParam,
  RunnerControl,
  RunnerCreate,
  RunnerFileHeaders,
  RunnerSoftware, runnerCompatibility,
  RunnerRegister,
  RunnerRegistered,
  RunnerSecret,
  RunnerView,
  ConnectionRename,
  CapacityPolicy, ReplyCheckReport, RepositoryBinding, OwnedRepositoryBinding, RepositoryBindingPatch, ExecutionHold, ResolveHold, ApprovalConsumption, GrantUse,
} from '@synauta/contracts';
import { AdvisorStore } from './advisor-store.js';
import { DomainError } from './errors.js';
import type { RunnerStore } from './runner-store.js';

const json = (schema: z.ZodType) => ({
  description: 'Success',
  content: { 'application/json': { schema } },
});
const error = {
  description: 'Rejected',
  content: { 'application/json': { schema: ErrorResponse } },
};
const errors = {
  400: error,
  401: error,
  403: error,
  404: error,
  409: error,
  413: error,
  429: error,
  503: error,
};
const ok = z.strictObject({ ok: z.literal(true) });
const body = (schema: z.ZodType) => ({
  required: true as const,
  content: { 'application/json': { schema } },
});
const machine = [{ runnerBearer: [] }];
const owner = [{ ownerBearer: [] }, { browserSession: [] }];
// Exact method/path matching prevents a machine credential from reaching owner APIs.
export function isRunnerRoute(method: string, path: string) {
  return (
    (method === 'POST' &&
      (/^\/v1\/runners\/(advisor\/(claim|reply|status)|register|reply-checks|agent-requests(\/poll)?|[a-f0-9-]{36}\/heartbeat)$/.test(path) ||
        /^\/v1\/runs\/(claim|[a-f0-9-]{36}\/(events|complete|files|settle|consume-approval|step-approvals(\/[a-f0-9-]{36})?))$/.test(
          path,
        ))) ||
    (method === 'GET' &&
      /^\/v1\/runs\/[a-f0-9-]{36}\/attachments\/[a-f0-9-]{36}$/.test(path))
  );
}
export function registerRunners(app: OpenAPIHono, runners: RunnerStore) {
  // Check the report before schema validation. Released clients negotiate
  // optional features on 400, but must stop on a version refusal (409).
  app.use('/v1/runners/*',async (c,next)=>{
    const registration=c.req.path==='/v1/runners/register';
    if(c.req.method==='POST' && (registration || c.req.path.endsWith('/heartbeat'))){
      const id=await runners.authenticate(c.req.raw);
      if(!registration && c.req.path!=='/v1/runners/'+id+'/heartbeat')throw new DomainError('runner_mismatch',403);
      const input=await c.req.json<{software?:unknown}>();
      if(registration || input?.software!==undefined){
        const report=RunnerSoftware.safeParse(input?.software);
        if(!report.success || runnerCompatibility(report.data).status==='unsupported')await runners.refuseVersion(id);
      }
    }
    return next();
  });
  app.openapi(createRoute({method:'post',path:'/v1/runners/reply-checks',security:machine,
    request:{body:body(ReplyCheckReport)},responses:{...errors,200:json(ok)}}),
    async c=>c.json(await runners.reportReplies(await runners.authenticate(c.req.raw),ReplyCheckReport.parse(c.req.valid('json')).checks),200));
  const advisor = new AdvisorStore(runners.store);
  app.openapi(createRoute({method:'post',path:'/v1/runners/advisor/claim',security:machine,
    request:{body:body(z.strictObject({}))},responses:{...errors,200:json(AdvisorJob.nullable())}}),
    async c=>c.json(await advisor.claim(await runners.authenticate(c.req.raw)),200));
  app.openapi(createRoute({method:'post',path:'/v1/runners/advisor/status',security:machine,
    request:{body:body(z.strictObject({id:EntityId}))},responses:{...errors,200:json(z.object({active:z.boolean()}))}}),
    async c=>c.json({active:await advisor.active(await runners.authenticate(c.req.raw),(c.req.valid('json') as {id:string}).id)},200));
  app.openapi(createRoute({method:'post',path:'/v1/runners/advisor/reply',security:machine,
    request:{body:body(AdvisorReply)},responses:{...errors,200:json(z.object({accepted:z.boolean()}))}}),
    async c=>c.json({accepted:await advisor.reply(await runners.authenticate(c.req.raw),AdvisorReply.parse(c.req.valid('json')))},200));
  const fence = {fencingToken: z.number().int().positive()};
  const consumption = z.union([ApprovalConsumption.extend(fence), z.strictObject({...fence, grant: GrantUse})]);
  app.openapi(createRoute({method:'post',path:'/v1/runs/{id}/consume-approval',security:machine,request:{params:IdParam,body:body(consumption)},responses:{...errors,200:json(ok)}}),async c=>{
    const input = consumption.parse(c.req.valid('json'));
    const runner = await runners.authenticate(c.req.raw), run = c.req.valid('param').id;
    return c.json('grant' in input
      ? await runners.consumeApproval(runner, run, input.fencingToken, input.grant)
      : await runners.consumeApproval(runner, run, input.fencingToken, input.approvalId, input.payloadHash), 200);
  });
  app.openapi(createRoute({method:'get',path:'/v1/repository-bindings',security:owner,responses:{...errors,200:json(z.array(OwnedRepositoryBinding))}}),async c=>c.json(await runners.store.admission.bindings(),200));
  app.openapi(createRoute({method:'patch',path:'/v1/repository-bindings/{id}',security:owner,request:{params:z.object({id:EntityId}),body:body(RepositoryBindingPatch)},responses:{...errors,200:json(OwnedRepositoryBinding)}}),async c=>c.json(await runners.store.admission.updateBinding(c.req.valid('param').id,RepositoryBindingPatch.parse(await c.req.json()).separateCopies),200));
  app.openapi(createRoute({method:'post',path:'/v1/repository-bindings',security:owner,request:{body:body(RepositoryBinding.omit({id:true}))},responses:{...errors,200:json(RepositoryBinding)}}),async c=>c.json(await runners.store.admission.createBinding(RepositoryBinding.omit({id:true}).parse(await c.req.json()).name),200));
  app.openapi(createRoute({method:'patch',path:'/v1/runners/{id}',security:owner,request:{params:IdParam,body:body(ConnectionRename)},responses:{...errors,200:json(RunnerView)}}),async c=>c.json(await runners.rename(c.req.valid('param').id,ConnectionRename.parse(await c.req.json()).name),200));
  app.openapi(createRoute({method:'delete',path:'/v1/runners/{id}',security:owner,request:{params:IdParam},responses:{...errors,200:json(ok)}}),async c=>c.json(await runners.remove(c.req.valid('param').id),200));
  app.openapi(createRoute({method:'patch',path:'/v1/runners/{id}/capacity',security:owner,request:{params:IdParam,body:body(CapacityPolicy)},responses:{...errors,200:json(ok)}}),async c=>{await runners.store.admission.policy(c.req.valid('param').id,CapacityPolicy.parse(await c.req.json()));return c.json({ok:true as const},200);});
  app.openapi(createRoute({method:'get',path:'/v1/runs/{id}/holds',security:owner,request:{params:IdParam},responses:{...errors,200:json(z.array(ExecutionHold))}}),async c=>c.json(await runners.store.admission.holds(undefined,c.req.valid('param').id),200));
  app.openapi(createRoute({method:'post',path:'/v1/runs/{id}/resolve-hold',security:owner,request:{params:IdParam,body:body(ResolveHold)},responses:{...errors,200:json(ok)}}),async c=>{await runners.store.admission.resolve(c.req.valid('param').id,ResolveHold.parse(await c.req.json()));return c.json({ok:true as const},200);});
  const settlement=z.strictObject({fencingToken:z.number().int().positive(),quiescent:z.literal(true)});
  app.openapi(createRoute({method:'post',path:'/v1/runs/{id}/settle',security:machine,request:{params:IdParam,body:body(settlement)},responses:{...errors,200:json(ok)}}),async c=>c.json(await runners.settle(await runners.authenticate(c.req.raw),c.req.valid('param').id,settlement.parse(await c.req.json()).fencingToken),200));
  app.openAPIRegistry.registerComponent('securitySchemes', 'runnerBearer', {
    type: 'http',
    scheme: 'bearer',
  });
  app.openapi(
    createRoute({
      method: 'get',
      path: '/v1/runners',
      security: owner,
      responses: { ...errors, 200: json(z.array(RunnerView)) },
    }),
    async (c) => c.json(await runners.list(), 200),
  );
  app.openapi(
    createRoute({
      method: 'post',
      path: '/v1/runners',
      security: owner,
      request: { body: body(RunnerCreate) },
      responses: { ...errors, 200: json(RunnerSecret) },
    }),
    async (c) =>
      c.json(
        await runners.create(RunnerCreate.parse(await c.req.json()).name),
        200,
      ),
  );
  app.openapi(
    createRoute({
      method: 'post',
      path: '/v1/runners/{id}/rotate',
      security: owner,
      request: { params: IdParam },
      responses: { ...errors, 200: json(RunnerSecret) },
    }),
    async (c) => c.json(await runners.rotate(c.req.valid('param').id), 200),
  );
  app.openapi(
    createRoute({
      method: 'post',
      path: '/v1/runners/{id}/revoke',
      security: owner,
      request: { params: IdParam },
      responses: { ...errors, 200: json(RunnerView) },
    }),
    async (c) => c.json(await runners.revoke(c.req.valid('param').id), 200),
  );
  app.openapi(
    createRoute({
      method: 'post',
      path: '/v1/runners/register',
      security: machine,
      request: { body: body(RunnerRegister) },
      responses: { ...errors, 200: json(RunnerRegistered) },
    }),
    async (c) =>
      c.json(
        await runners.register(
          await runners.authenticate(c.req.raw),
          RunnerRegister.parse(await c.req.json()),
        ),
        200,
      ),
  );
  app.openapi(
    createRoute({
      method: 'post',
      path: '/v1/runners/{id}/heartbeat',
      security: machine,
      request: { params: IdParam, body: body(Heartbeat) },
      responses: { ...errors, 200: json(RunnerControl) },
    }),
    async (c) => {
      const id = await runners.authenticate(c.req.raw);
      if (c.req.valid('param').id !== id)
        throw new DomainError('runner_mismatch', 403);
      return c.json(
        await runners.control(id, Heartbeat.parse(await c.req.json())),
        200,
      );
    },
  );
  app.openapi(
    createRoute({
      method: 'post',
      path: '/v1/runs/claim',
      security: machine,
      request: { body: body(Claim) },
      responses: { ...errors, 200: json(ClaimResponse) },
    }),
    async (c) => {
      const id = await runners.authenticate(c.req.raw);
      const input = Claim.parse(await c.req.json());
      if (id !== input.runnerId) throw new DomainError('runner_mismatch', 403);
      const deadline = Date.now() + input.waitSeconds * 1000;
      do {
        await runners.authenticate(c.req.raw);
        const result = await runners.claim(id, input.requestId, input.recover === true);
        if (result.work || Date.now() >= deadline) return c.json(result, 200);
        await new Promise((resolve) => setTimeout(resolve, 500));
      } while (!c.req.raw.signal.aborted);
      return c.json({ work: null, cancellations: [] }, 200);
    },
  );
  app.openapi(
    createRoute({
      method: 'post',
      path: '/v1/runs/{id}/events',
      security: machine,
      request: { params: IdParam, body: body(EventPost) },
      responses: { ...errors, 200: json(RunnerControl) },
    }),
    async (c) => {
      const input = EventPost.parse(await c.req.json());
      if (input.runId !== c.req.valid('param').id)
        throw new DomainError('run_mismatch');
      return c.json(
        await runners.event(await runners.authenticate(c.req.raw), input),
        200,
      );
    },
  );
  app.openapi(
    createRoute({
      method: 'post',
      path: '/v1/runs/{id}/complete',
      security: machine,
      request: { params: IdParam, body: body(CompletePost) },
      responses: { ...errors, 200: json(ok) },
    }),
    async (c) => {
      const input = CompletePost.parse(await c.req.json());
      if (input.runId !== c.req.valid('param').id)
        throw new DomainError('run_mismatch');
      return c.json(
        await runners.complete(await runners.authenticate(c.req.raw), input),
        200,
      );
    },
  );
  app.openapi(
    createRoute({
      method: 'post',
      path: '/v1/runs/{id}/files',
      security: machine,
      request: { params: IdParam, headers: RunnerFileHeaders },
      responses: { ...errors, 200: json(AttachmentView) },
    }),
    async (c) => {
      const id = await runners.authenticate(c.req.raw);
      const headers = c.req.valid('header');
      const runId = c.req.valid('param').id;
      if (!runners.files) throw new DomainError('attachments_unavailable', 503);
      let filename: string;
      try {
        filename = decodeURIComponent(headers['x-synauta-filename']);
      } catch {
        throw new DomainError('invalid_filename');
      }
      return c.json(
        await runners.transaction(async (client) => {
          const run = await runners.held(
            client,
            id,
            runId,
            headers['x-synauta-fence'],
            false,
          );
          if (run.cancel_requested) throw new DomainError('run_cancelled', 409);
          if (run.issuing_sign_in) throw new DomainError('file_output_unavailable', 409);
          if(!(run.runner_capabilities as {fileOutput?:boolean})?.fileOutput)throw new DomainError('file_output_unavailable',409);
          await client.query(
            'SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
            [`run-file:${runId}`],
          );
          const prior = (
            await client.query<{ id: string }>(
              'SELECT id FROM attachments WHERE run_id=$1 AND upload_key=$2',
              [runId, headers['x-synauta-file-key']],
            )
          ).rows[0];
          if (prior) {
            const previous=(await runners.files!.get(prior.id,String(run.room_id))).attachment;
            if(previous.filename!==filename||previous.size!==Number(headers['x-synauta-file-size'])||(headers['x-synauta-file-sha256']&&previous.sha256!==headers['x-synauta-file-sha256']))throw new DomainError('file_key_conflict',409);
            const current=await runners.held(client,id,runId,headers['x-synauta-fence']);if(current.cancel_requested)throw new DomainError('run_cancelled',409);
            return previous;
          }
          const totals=(await client.query<{count:number;bytes:string}>('SELECT count(*)::int AS count,coalesce(sum(size),0)::text AS bytes FROM attachments WHERE run_id=$1',[runId])).rows[0]!;
          if(totals.count>=8||Number(totals.bytes)+Number(headers['x-synauta-file-size'])>20*1024*1024)throw new DomainError('artifact_limit',409);
          const file = await runners.files!.upload(
            String(run.room_id),
            filename,
            Number(headers['x-synauta-file-size']),
            c.req.raw.body ??
              new ReadableStream({
                start(controller) {
                  controller.close();
                },
              }),
            { runId, uploadKey: headers['x-synauta-file-key'] },
          );
          try {
            if(headers['x-synauta-file-sha256']&&file.sha256!==headers['x-synauta-file-sha256'])throw new DomainError('file_checksum_mismatch',409);
            const current = await runners.held(
              client,
              id,
              runId,
              headers['x-synauta-fence'],
            );
            if (current.cancel_requested)
              throw new DomainError('run_cancelled', 409);
          } catch (error) {
            await runners.files!.removePending(file.id);
            throw error;
          }
          return { ...file, direction: 'out' as const };
        }),
        200,
      );
    },
  );
  const downloadParams = z.object({ id: z.uuid(), file: z.uuid() });
  app.openapi(
    createRoute({
      method: 'get',
      path: '/v1/runs/{id}/attachments/{file}',
      security: machine,
      request: {
        params: downloadParams,
        headers: z.object({
          'x-synauta-fence': z.coerce.number().int().positive(),
        }),
      },
      responses: {
        ...errors,
        200: {
          description: 'Authorized run attachment bytes',
          content: {
            'application/octet-stream': {
              schema: z.string().openapi({ format: 'binary' }),
            },
          },
        },
      },
    }),
    async (c) => {
      const id = await runners.authenticate(c.req.raw);
      const params = c.req.valid('param');
      if (!runners.files) throw new DomainError('attachments_unavailable', 503);
      await runners.transaction(async (client) => {
        const row = await runners.held(
          client,
          id,
          params.id,
          c.req.valid('header')['x-synauta-fence'],
        );
        const claim = await runners.store.claimed(client, row);
        if (
          !claim.context.messages.some((m) =>
            m.attachments.some((a) => a.id === params.file),
          )
        )
          throw new DomainError('attachment_not_found', 404);
      });
      const result = await runners.files.download(params.file);
      c.header('Content-Type', 'application/octet-stream');
      return c.body(result.body, 200);
    },
  );
}
