// SPDX-License-Identifier: AGPL-3.0-only
import {testSoftware} from './software.js';
import { workStatus } from '../../src/work-status.js';
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID, createHash } from 'node:crypto';
import pg from 'pg';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AttachmentService } from '../../src/attachments.js';
import { RunnerClient } from '../../../../packages/runner/src/client.js';
import { LocalAttachmentStorage } from '../../src/attachment-storage.js';
import { WorkItemCreate, CompletePost, TaskRequest, ScheduleDefinition } from '@synauta/contracts';
import { RoomStore } from '../../src/store.js';
import { RunnerStore } from '../../src/runner-store.js';
import { applyMigrations } from '../../src/database.js';
import { createApp } from '../../src/app.js';
import { RunStreams } from '../../src/live.js';
import {AcpExecutor} from '../../../../packages/acp/dist/adapter.js';
import {fileURLToPath} from 'node:url';
const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname))
  throw new Error('Dedicated TEST_DATABASE_URL required');
const pool = new pg.Pool({ connectionString: url, max: 12 });
const caps = {
  imageInput: false,
  fileInput: false,
  fileOutput: false,
  tools: false,
  nativeSessions: false,
  streaming: true,
  cancellation: true,
  usage: true,
  readOnlyEnforced: false,
};
let store: RoomStore;
let runners: RunnerStore;
beforeAll(async () => {
  await applyMigrations(pool);
});
beforeEach(async () => {
  const owner = (
    await pool.query<{ id: string }>(
      "INSERT INTO owners(display_name,auth_identity) VALUES ('Runner test',$1) RETURNING id",
      [randomUUID()],
    )
  ).rows[0]!;
  store = new RoomStore(pool, owner.id);
  runners = new RunnerStore(store, new RunStreams());
});
afterAll(async () => {
  await pool.end();
});
async function setup(fileOutput=false) {
  const runner = await runners.create('Test runner');
  const instance = await store.createModel({
    name: 'External agent',
    kind: 'agent', adapter: 'external-agent',
    providerRef: 'local',
    model: 'synthetic',
    executionTarget: 'runner:' + runner.runner.id,
  });
  await runners.register(runner.runner.id, {
    protocol: 'v1', software:testSoftware,
    features: ['execution-timing'],
    instances: [{ id: instance.id, capabilities: {...caps,fileOutput} }],
    repositoryBindings: [],
  });
  const room = await store.createRoom({ title: 'Runner room' });
  const seat = await store.addParticipant(room.id, {
    modelId: instance.id,
    handle: 'remote',
    displayName: 'Remote',
    position: 0,
  });
  const message = await store.postMessage(
    room.id,
    '@remote Read the shared message',
    'start',
  );
  return { runner, instance, room, seat, message };
}
const auth = (token: string) =>
  new Request('http://localhost/v1/runs/claim', {
    headers: { authorization: 'Bearer ' + token },
  });
describe('runner protocol persisted ownership and replay protection', () => {
  it('binds execution to one runner, preserves a claim across reply loss and rejects replayed completions with different content', async () => {
    const { runner, room } = await setup();
    const other = await runners.create('Other runner');
    expect(await store.claim()).toBeNull();
    await expect(runners.claim(other.runner.id,randomUUID())).rejects.toMatchObject({code:'runner_unsupported'});
    const requestId = randomUUID();
    const a = (await runners.claim(runner.runner.id, requestId)).work!;
    const b = (await runners.claim(runner.runner.id, requestId)).work!;
    expect(b.lease.runId).toBe(a.lease.runId);
    expect(
      (await runners.claim(runner.runner.id, randomUUID())).work,
    ).toBeNull();
    const completion = CompletePost.parse({
      runId: a.lease.runId,
      fencingToken: a.lease.fencingToken,
      status: 'succeeded',
      text: 'Done',
    });
    // Wire completion has a fence, never a lease expiry supplied by the caller.
    await runners.complete(runner.runner.id, completion);
    await runners.complete(runner.runner.id, completion);
    await expect(
      runners.complete(runner.runner.id, { ...completion, text: 'Different' }),
    ).rejects.toMatchObject({ code: 'completion_conflict' });
    expect(
      (await store.history(room.id)).messages.filter(
        (m) => m.authorKind === 'participant',
      ),
    ).toHaveLength(1);
    expect((await runners.claim(runner.runner.id, requestId)).work).toBeNull();
  });
  it('does not show an agent\'s own error text in the room (v0.4.2: failure reports instead)', async () => {
    const { runner, room } = await setup();
    const work = (await runners.claim(runner.runner.id, randomUUID())).work!;
    await runners.complete(runner.runner.id, CompletePost.parse({runId: work.lease.runId, fencingToken: work.lease.fencingToken, status: 'failed', errorCode: 'adapter_failed', errorDetail: 'Authentication required (-32000)'}));
    const last = (await store.history(room.id)).messages.at(-1)!;
    expect(last.body).toBe('Run stopped: adapter_failed. The connector did not report a reason before it stopped.');
    expect(() => CompletePost.parse({runId: work.lease.runId, fencingToken: 1, status: 'failed', errorDetail: 'two\nlines'})).toThrow();
  });
  it('recovers an interrupted claim without being handed work queued since', async () => {
    const { runner } = await setup();
    // A claim journalled before a crash that never got a run must not take the queued one.
    expect((await runners.claim(runner.runner.id, randomUUID(), true)).work).toBeNull();
    const requestId = randomUUID();
    const work = (await runners.claim(runner.runner.id, requestId)).work!;
    expect(work).not.toBeNull();
    // A claim that did get a run recovers that run.
    expect((await runners.claim(runner.runner.id, requestId, true)).work!.lease.runId).toBe(work.lease.runId);
  });
  it('deduplicates deltas, refuses event gaps and delivers Stop through heartbeats', async () => {
    const { runner, room } = await setup();
    const work = (await runners.claim(runner.runner.id, randomUUID())).work!;
    const fence = {
      runId: work.lease.runId,
      fencingToken: work.lease.fencingToken,
    };
    const event = {
      ...fence,
      sequence: 1,
      event: { type: 'delta' as const, text: 'Once' },
    };
    await runners.event(runner.runner.id, event);
    await runners.event(runner.runner.id, event);
    expect(runners.streams!.current(room.id)[0]?.text).toBe('Once');
    await expect(
      runners.event(runner.runner.id, { ...event, sequence: 3 }),
    ).rejects.toMatchObject({ code: 'event_gap' });
    await store.stopRun(fence.runId);
    expect(
      (
        await runners.control(runner.runner.id, {
          runnerId: runner.runner.id,
          leases: [fence],
        })
      ).cancellations,
    ).toEqual([fence.runId]);
    await runners.complete(
      runner.runner.id,
      CompletePost.parse({ ...fence, status: 'cancelled' }),
    );
    expect((await store.getRun(fence.runId)).status).toBe('cancelled');
  });
  it('rotates a credential during a run, expires the overlap and revokes all access', async () => {
    const { runner } = await setup();
    const work = (await runners.claim(runner.runner.id, randomUUID())).work!;
    const rotated = await runners.rotate(runner.runner.id);
    expect(await runners.authenticate(auth(runner.credential))).toBe(
      runner.runner.id,
    );
    expect(await runners.authenticate(auth(rotated.credential))).toBe(
      runner.runner.id,
    );
    await pool.query(
      "UPDATE runners SET previous_until=now()-interval '1 second' WHERE id=$1",
      [runner.runner.id],
    );
    await expect(
      runners.authenticate(auth(runner.credential)),
    ).rejects.toMatchObject({ code: 'unauthorized' });
    await runners.complete(
      runner.runner.id,
      CompletePost.parse({
        runId: work.lease.runId,
        fencingToken: work.lease.fencingToken,
        status: 'succeeded',
        text: 'Completed after rotation',
      }),
    );
    await runners.revoke(runner.runner.id);
    await expect(
      runners.authenticate(auth(rotated.credential)),
    ).rejects.toMatchObject({ code: 'unauthorized' });
  });
  it('interrupts lost leases without replay and rejects their stale result', async () => {
    const { runner, room, instance } = await setup();
    const work = (await runners.claim(runner.runner.id, randomUUID())).work!;
    const registration={protocol:'v1',instances:[{id:instance.id,capabilities:caps}],repositoryBindings:[]};
    await expect(runners.register(runner.runner.id,{...registration,software:{...testSoftware,version:'0.3.9'}})).rejects.toMatchObject({code:'runner_unsupported'});
    await pool.query(
      "UPDATE runs SET lease_expires_at=now()-interval '1 second' WHERE id=$1",
      [work.lease.runId],
    );
    await store.recoverExpired();
    await runners.register(runner.runner.id,{...registration,software:testSoftware});
    await expect(
      runners.complete(
        runner.runner.id,
        CompletePost.parse({
          runId: work.lease.runId,
          fencingToken: work.lease.fencingToken,
          status: 'succeeded',
          text: 'Too late',
        }),
      ),
    ).rejects.toMatchObject({ code: 'stale_lease' });
    expect(
      (await runners.claim(runner.runner.id, randomUUID())).work,
    ).toBeNull();
    expect((await store.listRuns(room.id))[0]?.status).toBe('interrupted');
  });
  it('keeps machine credentials off owner routes and owner credentials off machine routes', async () => {
    const { runner } = await setup();
    const ownerToken = 'f'.repeat(64);
    const app = createApp({ ownerToken, store, ready: async () => {} });
    expect(
      (
        await app.request('/v1/rooms', {
          headers: { authorization: 'Bearer ' + runner.credential },
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await app.request('/v1/runs/claim', {
          method: 'POST',
          headers: {
            authorization: 'Bearer ' + ownerToken,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            runnerId: runner.runner.id,
            requestId: randomUUID(),
            waitSeconds: 0,
          }),
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await app.request('/v1/runners', {
          headers: { authorization: 'Bearer ' + ownerToken },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await app.request('/v1/runners/register', {
          method: 'POST',
          headers: {
            authorization: 'Bearer ' + runner.credential,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            protocol: 'v1', software:testSoftware,
            instances: [],
            repositoryBindings: [],
          }),
        })
      ).status,
    ).toBe(200);
  });
  it('reports offline instances and never dispatches around an unavailable first participant', async () => {
    const { runner, room } = await setup();
    await pool.query(
      "UPDATE runners SET last_heartbeat=now()-interval '60 seconds' WHERE id=$1",
      [runner.runner.id],
    );
    expect((await store.participants(room.id))[0]?.available).toBe(false);
    expect(
      (await runners.claim(runner.runner.id, randomUUID())).work,
    ).toBeNull();
    const second = await runners.create('Second connection');
    const server = await store.createModel({
      name: 'Second agent', kind: 'agent', adapter:'external-agent', executionTarget:'runner:'+second.runner.id,
      providerRef: 'local',
      model: 'synthetic',
    });
    await runners.register(second.runner.id,{protocol:'v1', software:testSoftware,instances:[{id:server.id,capabilities:caps}],repositoryBindings:[]});
    await store.addParticipant(room.id, {
      modelId: server.id,
      handle: 'server',
      displayName: 'Server',
      position: 1,
    });
    await store.postMessage(room.id, '@server Second', 'second');
    expect((await runners.claim(second.runner.id,randomUUID())).work).toBeNull();
  });
});

it('excludes queue time, retains the effective deadline across claim replay and bounds cancellation grace', async () => {
  const { runner, message } = await setup();
  await pool.query(
    "UPDATE runs SET chain_state=jsonb_set(jsonb_set(chain_state,'{limits,maxChainSeconds}','60'),'{startedAt}',to_jsonb($2::text)) WHERE id=$1",
    [message.runs[0]!.id, new Date(Date.now() - 58250).toISOString()],
  );
  const requestId = randomUUID();
  const work = (await runners.claim(runner.runner.id, requestId)).work!;
  expect(work.limits.maxRunSeconds).toBeGreaterThan(0);
  expect(work.limits.maxRunSeconds).toBe(60);
  const replay = (await runners.claim(runner.runner.id, requestId)).work!;
  expect(replay.deadlineAt).toBe(work.deadlineAt);
  expect(replay.limits.maxRunSeconds).toBeCloseTo(60,1);
  const fence = {
    runId: work.lease.runId,
    fencingToken: work.lease.fencingToken,
  };
  await store.stopRun(fence.runId);
  const result = await runners.control(runner.runner.id, {
    runnerId: runner.runner.id,
    leases: [fence],
  });
  expect(result.cancellations).toContain(fence.runId);
  expect(
    Date.parse(result.leases[0]!.expiresAt) - Date.now(),
  ).toBeLessThanOrEqual(15000);
});
it('accepts a maximum Unicode completion and isolates event traffic from owner Stop and heartbeat', async () => {
  const { runner } = await setup();
  const work = (await runners.claim(runner.runner.id, randomUUID())).work!;
  const token = 'e'.repeat(64);
  const app = createApp({ ownerToken: token, store, ready: async () => {} });
  const fence = {
    runId: work.lease.runId,
    fencingToken: work.lease.fencingToken,
  };
  const headers = {
    authorization: 'Bearer ' + runner.credential,
    'content-type': 'application/json',
  };
  // Invalid events still consume the event quota, without touching lease state.
  for (let n = 0; n < 1800; n++)
    expect(
      (
        await app.request(`/v1/runs/${fence.runId}/events`, {
          method: 'POST',
          headers,
          body: '{}',
        })
      ).status,
    ).toBe(400);
  expect(
    (
      await app.request(`/v1/runs/${fence.runId}/events`, {
        method: 'POST',
        headers,
        body: '{}',
      })
    ).status,
  ).toBe(429);
  expect(
    (
      await app.request(`/v1/runners/${runner.runner.id}/heartbeat`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ runnerId: runner.runner.id, leases: [fence] }),
      })
    ).status,
  ).toBe(200);
  const completion = CompletePost.parse({
    ...fence,
    status: 'succeeded',
    text: '\u6d4b'.repeat(65536),
  });
  expect(
    (
      await app.request(`/v1/runs/${fence.runId}/complete`, {
        method: 'POST',
        headers,
        body: JSON.stringify(completion),
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await app.request('/v1/rooms', {
        headers: { authorization: 'Bearer ' + token },
      })
    ).status,
  ).toBe(200);
});
it('keeps streaming output uploads off the heartbeat lock and links output to exactly one message', async () => {
  const { runner, room } = await setup(true);
  const root = await mkdtemp(join(tmpdir(), 'synauta-run-files-'));
  try {
    const files = new AttachmentService(
      pool,
      store.ownerId,
      new LocalAttachmentStorage(root),
    );
    const app = createApp({
      ownerToken: 'e'.repeat(64),
      store,
      attachments: files,
      ready: async () => {},
    });
    const work = (await runners.claim(runner.runner.id, randomUUID())).work!;
    const fence = {
      runId: work.lease.runId,
      fencingToken: work.lease.fencingToken,
    };
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        controller = c;
      },
    });
    const key = randomUUID();
    const headers = {
      authorization: 'Bearer ' + runner.credential,
      'x-synauta-fence': String(fence.fencingToken),
      'x-synauta-file-key': key,
      'x-synauta-filename': 'report.txt',
      'x-synauta-file-size': '6',
    };
    const pending = app.request(`/v1/runs/${fence.runId}/files`, {
      method: 'POST',
      headers,
      body,
      duplex: 'half',
    } as RequestInit);
    // Wait for the reservation, while holding the stream open.
    for (let n = 0; n < 100; n++) {
      if (
        (
          await pool.query('SELECT id FROM attachments WHERE upload_key=$1', [
            key,
          ])
        ).rowCount
      )
        break;
      await new Promise((r) => setTimeout(r, 10));
    }
    await expect(
      Promise.race([
        runners.control(runner.runner.id, {
          runnerId: runner.runner.id,
          leases: [fence],
        }),
        new Promise((_, reject) =>
          setTimeout(
            () => reject(new Error('Heartbeat blocked by upload')),
            1000,
          ).unref(),
        ),
      ]),
    ).resolves.toMatchObject({ cancellations: [] });
    controller.enqueue(Buffer.from('report'));
    controller.close();
    const response = await pending;
    expect(response.status).toBe(200);
    const file = (await response.json()) as { id: string };
    expect(await files.listPending(room.id)).toEqual([]);
    await expect(
      store.postMessage(room.id, 'Steal output', 'steal', [file.id]),
    ).rejects.toMatchObject({ code: 'attachment_unavailable' });
    const repeated = await app.request(`/v1/runs/${fence.runId}/files`, {
      method: 'POST',
      headers,
      body: 'report',
    });
    expect(((await repeated.json()) as { id: string }).id).toBe(file.id);
    await runners.complete(
      runner.runner.id,
      CompletePost.parse({
        ...fence,
        status: 'succeeded',
        text: 'Report attached',
        attachmentIds: [file.id],
      }),
    );
    const linked = (await files.get(file.id)).attachment;
    expect(linked.direction).toBe('out');
    expect(linked.messageId).toBeTruthy();
    expect((await files.bytes(file.id)).bytes.toString()).toBe('report');
    await expect(
      store.postMessage(room.id, 'Relink output', 'relink', [file.id]),
    ).rejects.toMatchObject({ code: 'attachment_unavailable' });
    expect((await files.get(file.id)).attachment.messageId).toBe(
      linked.messageId,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
it('advances native cursors only on accepted completion and resets them after interruption', async () => {
  const runner = await runners.create('Native runner');
  const binding = (await store.admission.createBinding('Fixture')).id;
  const instance = await store.createModel({
    name: 'Agent',
    providerRef: 'local',
    model: 'synthetic',
    kind: 'agent',
    adapter: 'external-agent',
    executionTarget: 'runner:' + runner.runner.id,
  });
  await runners.register(runner.runner.id, {
    protocol: 'v1', software:testSoftware,
    features: ['execution-timing','concurrent-execution'],
    capacity:{mappingRevision:randomUUID(),connector:6,agents:[{id:instance.id,maximum:3,verified:3,repositoryBindingIds:[binding]}]},
    instances: [
      {
        id: instance.id,
        capabilities: {
          ...caps,
          tools: true,
          nativeSessions: true,
          readOnlyEnforced: true,
          fileOutput: true,
        },
      },
    ],
    repositoryBindings: [{ id: binding, name: 'Fixture' }],
  });
  const room = await store.createRoom({
    title: 'Native sessions',
    repositoryBindingId: binding,
  });
  const seat = await store.addParticipant(room.id, {
    modelId: instance.id,
    handle: 'agent',
    displayName: 'Agent',
    position: 0,
  });
  await store.postMessage(room.id, '@agent First', 'first');
  const first = (await runners.claim(runner.runner.id, randomUUID())).work!;
  expect(first.nativeSession).toBeNull();
  await runners.complete(
    runner.runner.id,
    CompletePost.parse({
      runId: first.lease.runId,
      fencingToken: first.lease.fencingToken,
      status: 'succeeded',
      quiescent:true,
      text: 'First',
      nativeSession: { id: 'native-one' },
    }),
  );
  await store.postMessage(room.id, '@agent Second', 'second');
  const second = (await runners.claim(runner.runner.id, randomUUID())).work!;
  expect(second.nativeSession).toEqual({
    ref: { id: 'native-one' },
    deliveredUptoSeq: first.context.uptoSeq,
  });
  await expect(
    runners.complete(
      runner.runner.id,
      CompletePost.parse({
        runId: second.lease.runId,
        fencingToken: second.lease.fencingToken,
        status: 'succeeded',
      quiescent:true,
        text: 'Wrong resume',
        nativeSession: { id: 'different' },
        resumed: true,
      }),
    ),
  ).rejects.toMatchObject({ code: 'invalid_native_session' });
  await runners.complete(
    runner.runner.id,
    CompletePost.parse({
      runId: second.lease.runId,
      fencingToken: second.lease.fencingToken,
      status: 'succeeded',
      quiescent:true,
      text: 'Second',
      nativeSession: { id: 'native-one' },
      resumed: true,
    }),
  );
  const saved = (
    await pool.query('SELECT * FROM native_sessions WHERE participant_id=$1', [
      seat.id,
    ])
  ).rows[0];
  expect(saved.delivered_upto_seq).toBe(second.context.uptoSeq);
  await store.postMessage(room.id, '@agent Third', 'third');
  const third = (await runners.claim(runner.runner.id, randomUUID())).work!;
  await pool.query(
    "UPDATE runs SET lease_expires_at=now()-interval '1 second' WHERE id=$1",
    [third.lease.runId],
  );
  await store.recoverExpired();
  expect(
    (
      await pool.query(
        'SELECT * FROM native_sessions WHERE participant_id=$1',
        [seat.id],
      )
    ).rowCount,
  ).toBe(0);
});

it('runs the standalone client over HTTP contracts and replays lost responses without another execution', async () => {
  const { runner, instance, room } = await setup();
  const root = await mkdtemp(join(tmpdir(), 'synauta-client-'));
  try {
    const credentialFile = join(root, 'credential');
    await writeFile(credentialFile, runner.credential, { mode: 0o600 });
    const files = new AttachmentService(
      pool,
      store.ownerId,
      new LocalAttachmentStorage(join(root, 'files')),
    );
    const app = createApp({
      ownerToken: 'e'.repeat(64),
      store,
      attachments: files,
      ready: async () => {},
    });
    let lostClaim = false;
    let lostComplete = false;
    let executions = 0;
    const fetcher: typeof fetch = async (input, init) => {
      const path = String(input);
      const response = await app.request(path, init);
      if (path.endsWith('/claim') && !lostClaim) {
        lostClaim = true;
        throw new Error('Synthetic lost claim response');
      }
      if (path.endsWith('/complete') && !lostComplete) {
        lostComplete = true;
        throw new Error('Synthetic lost completion response');
      }
      return response;
    };
    const client = new RunnerClient(
      {
        server: 'http://localhost',
        credentialFile,
        stateDirectory: join(root, 'state'),
        instances: [
          { id: instance.id },
        ],
      },
      {
        capabilities: () => ({...caps,fileOutput:true}),
        async execute(_work, _signal, emit) {
          executions++;
          await emit('A streamed reply');
          return {
            text: 'A final reply',
            nativeSession: null,
            resumed: false,
            usage: null,
            replyRequests: [],
            files: [
              {
                filename: 'report.txt',
                bytes: Buffer.from('Downloadable report'),
              },
            ],
          };
        },
      },
      fetcher,
    );
    await client.register();
    expect(await client.once()).toBe(true);
    await client.recover();
    expect(await client.once()).toBe(false);
    expect(executions).toBe(1);
    const replies = (await store.history(room.id)).messages.filter(
      (m) => m.authorKind === 'participant',
    );
    expect(replies).toHaveLength(1);
    expect(replies[0]!.attachments).toHaveLength(1);
    expect(
      (await files.bytes(replies[0]!.attachments[0]!.id)).bytes.toString(),
    ).toBe('Downloadable report');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('does not start an adapter when shutdown races a successful claim response', async () => {
  const { runner, instance } = await setup();
  const root = await mkdtemp(join(tmpdir(), 'synauta-stop-'));
  try {
    const credentialFile = join(root, 'credential');
    await writeFile(credentialFile, runner.credential, { mode: 0o600 });
    const app = createApp({
      ownerToken: 'e'.repeat(64),
      store,
      ready: async () => {},
    });
    let executions = 0;
    const fetcher: typeof fetch = async (input, init) => {
      const response = await app.request(String(input), init);
      if (String(input).endsWith('/claim')) client.stop();
      return response;
    };
    const client = new RunnerClient(
      {
        server: 'http://localhost',
        credentialFile,
        stateDirectory: join(root, 'state'),
        instances: [
          { id: instance.id },
        ],
      },
      {
        capabilities: () => ({...caps,fileOutput:true}),
        async execute() {
          executions++;
          throw new Error('Must not execute');
        },
      },
      fetcher,
    );
    await client.register();
    await client.once();
    expect(executions).toBe(0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('allows chat without repository or tool access and rejects owned-agent registration', async () => {
  const {runner,room,instance} = await setup();
  const work=(await runners.claim(runner.runner.id,randomUUID())).work!;
  // Released 0.4 connectors parse the agent with a strict schema: a new key breaks every claim.
  const released=['id','name','kind','adapter','executionTarget','available','providerRef','model','enabled','imageInput','fileInput','estimatedRunCostUsd'];
  expect(Object.keys(work.instance).every(key=>released.includes(key))).toBe(true);
  expect(work.repositoryBindingId).toBeNull();
  expect(work.capabilities).toMatchObject({tools:false,nativeSessions:false,readOnlyEnforced:false});
  expect(work.context.messages[0]?.body).toBe('@remote Read the shared message');
  await runners.complete(runner.runner.id,CompletePost.parse({runId:work.lease.runId,fencingToken:work.lease.fencingToken,status:'succeeded',text:'A reply from an existing agent'}));
  expect((await store.history(room.id)).messages.at(-1)?.body).toBe('A reply from an existing agent');
  const app=createApp({ownerToken:'c'.repeat(64),ready:async()=>{},store});
  for (const body of [
    {name:'Owned model',providerRef:'private',model:'gpt'},
    {name:'SDK agent',kind:'agent',adapter:'codex',executionTarget:instance.executionTarget},
    {name:'Secret input',executionTarget:instance.executionTarget,apiKeyFile:'external-secret'}
  ]) expect((await app.request('/v1/models',{method:'POST',headers:{authorization:'Bearer '+'c'.repeat(64),'content-type':'application/json'},body:JSON.stringify(body)})).status).toBe(400);
});

it('prevents retired seats from being re-enabled, retried or admitted by @all', async () => {
  const {room,instance,seat,message}=await setup();
  await pool.query("UPDATE participant_templates SET enabled=false,adapter='codex' WHERE id=$1",[instance.id]);
  await pool.query("UPDATE runs SET status='cancelled',finished_at=now() WHERE id=$1",[message.runs[0]!.id]);
  expect((await store.postMessage(room.id,'@all No retired dispatch','retired-all')).runs).toEqual([]);
  await expect(store.postMessage(room.id,'@remote No retired dispatch','retired-direct')).rejects.toMatchObject({code:'unknown_participant_handle'});
  await expect(store.updateParticipant(room.id,seat.id,{enabled:true})).rejects.toMatchObject({code:'integration_retired'});
  await expect(store.retry(message.runs[0]!.id,'retired-retry')).rejects.toMatchObject({code:'participant_unavailable'});
  // Clients are told plainly, so they hide the seat instead of offering Enable.
  expect((await store.participants(room.id)).find(p=>p.id===seat.id)).toMatchObject({retired:true,enabled:false});
  expect((await store.listModels()).find(m=>m.id===instance.id)).toMatchObject({retired:true});
  await pool.query('UPDATE participant_templates SET enabled=true WHERE id=$1',[instance.id]);
  await expect(store.addParticipant(room.id,{modelId:instance.id,handle:'again',displayName:'Again',position:1})).rejects.toMatchObject({code:'integration_retired'});
});

it('connects two ACP harnesses through room routing with a real scoped invitation and attachment download', async () => {
  const root=await mkdtemp(join(tmpdir(),'synauta-acp-db-'));
  const registration=await runners.create('Synthetic ACP connection');
  const credentialFile=join(root,'credential');await writeFile(credentialFile,registration.credential,{mode:0o600});
  const first=await store.createModel({name:'First ACP harness',kind:'agent',adapter:'external-agent',providerRef:'external',model:'user-owned',executionTarget:'runner:'+registration.runner.id});
  const second=await store.createModel({name:'Second ACP harness',kind:'agent',adapter:'external-agent',providerRef:'external',model:'user-owned',executionTarget:'runner:'+registration.runner.id});
  const connection={server:'http://localhost',credentialFile,stateDirectory:join(root,'state'),instances:[{id:first.id},{id:second.id}]};
  const marker=randomUUID(),folder=join(root,randomUUID());
  const executor=new AcpExecutor({connection,agents:[first,second].map(instance=>({instanceId:instance.id,env:{CODEX_HOME:join(folder,instance.id),LOCAL_MARKER:marker},command:process.execPath,args:[fileURLToPath(new URL('../../../../packages/acp/test/fixture.mjs',import.meta.url))],cwd:root}))},async()=>({outcome:{outcome:'cancelled'}}));
  const files=new AttachmentService(pool,store.ownerId,new LocalAttachmentStorage(join(root,'files')));
  const app=createApp({ownerToken:'f'.repeat(64),store,attachments:files,ready:async()=>{}});
  const bodies:string[]=[];
  const fetcher:typeof fetch=async(input,init)=>{if(typeof init?.body==='string')bodies.push(init.body);return app.request(String(input),init);};
  const client=new RunnerClient(connection,executor,fetcher);
  try {
    await executor.start();await client.register();
    const room=await store.createRoom({title:'ACP room',mode:'collaborative'});
    await store.addParticipant(room.id,{modelId:first.id,handle:'first',displayName:'First',position:0});
    await store.addParticipant(room.id,{modelId:second.id,handle:'peer',displayName:'Peer',position:1});
    const bytes=Buffer.from('Synthetic room attachment');
    const file=await files.upload(room.id,'note.txt',bytes.length,new ReadableStream({start(controller){controller.enqueue(bytes);controller.close();}}));
    await store.postMessage(room.id,'@first fixture:invite','acp-invite',[file.id]);
    expect(await client.once()).toBe(true);expect(await client.once()).toBe(true);
    const history=(await store.history(room.id)).messages;
    const replies=history.filter(message=>message.authorKind==='participant');
    expect(replies.map(reply=>reply.author)).toEqual(['first','peer']);
    expect(history[0]!.attachments[0]!.id).toBe(file.id);
    expect(JSON.stringify(replies)).not.toContain('PRIVATE_');
    expect((await store.listRuns(room.id)).slice(0,2).every(run=>run.status==='succeeded')).toBe(true);
    expect(bodies.length).toBeGreaterThan(0);
    const publicData=JSON.stringify([bodies,executor.reports(),await store.listModels(),await store.exportSnapshot(room.id)]);
    for(const value of [marker,folder,'CODEX_HOME','LOCAL_MARKER'])expect(publicData.includes(value)).toBe(false);
  } finally {client.stop();await executor.close();await rm(root,{recursive:true,force:true});}
});

it.each(['by-name','by-key'])('delivers a corrected ACP output %s through the room, Inbox and work item',async mode=>{
 const root=await mkdtemp(join(tmpdir(),'synauta-v02-flow-'));const registration=await runners.create('Synthetic full flow');const credentialFile=join(root,'credential');await writeFile(credentialFile,registration.credential,{mode:0o600});
 const models=[];for(const name of ['Author','Reviewer'])models.push(await store.createModel({name,kind:'agent',adapter:'external-agent',providerRef:'external',model:'fixture',executionTarget:'runner:'+registration.runner.id}));
 const connection={server:'http://localhost',credentialFile,stateDirectory:join(root,'state'),instances:models.map(m=>({id:m.id}))};
 const executor=new AcpExecutor({connection,agents:models.map(m=>({instanceId:m.id,command:process.execPath,args:[fileURLToPath(new URL('../../../../packages/acp/test/fixture.mjs',import.meta.url))],cwd:root}))},async()=>({outcome:{outcome:'cancelled'}}));
 const files=new AttachmentService(pool,store.ownerId,new LocalAttachmentStorage(join(root,'files'))),app=createApp({ownerToken:'f'.repeat(64),store,attachments:files,ready:async()=>{}});
 let lostFile=false;const fetcher:typeof fetch=async(input,init)=>{const response=await app.request(String(input),init);if(String(input).endsWith('/files')&&!lostFile){lostFile=true;throw new Error('Lost upload response');}return response;};const client=new RunnerClient(connection,executor,fetcher);
 try {
  await executor.start();await client.register();const room=await store.createRoom({title:'Complete connector fixture',mode:'collaborative'});
  const author=await store.addParticipant(room.id,{modelId:models[0]!.id,handle:'author',displayName:'Author',position:0});const peer=await store.addParticipant(room.id,{modelId:models[1]!.id,handle:'peer',displayName:'Reviewer',position:1});
  const item=await store.work.create(room.id,WorkItemCreate.parse({title:'Report',brief:'fixture:work-output '+mode,acceptance:['Report delivered'],makerId:author.id,reviewerIds:[peer.id]}));
  expect(await client.once()).toBe(true);
  const reply=(await store.history(room.id)).messages.find(m=>m.authorKind==='participant')!;
  expect(reply.body).toContain('Corrected the reference.');
  const id=reply.attachments[0]!.id;
  const headers={authorization:'Bearer '+'f'.repeat(64)};
  for(const path of ['/v1/rooms/'+room.id+'/work','/v1/inbox','/v1/work/'+item.id]){
    const response=await app.request(path,{headers});
    const value=await response.json();
    const rows=Array.isArray(value)?value:value.items??[value.item];
    expect(rows[0].outputs).toEqual([{kind:'attachment',attachmentId:id}]);
  }
  const file=await app.request('/v1/attachments/'+id+'?preview=1',{headers});
  expect(file.status).toBe(200);
  expect(await file.text()).toBe('A synthetic report.');
 }finally{client.stop();await executor.close();await rm(root,{recursive:true,force:true});}
});

it('runs a scheduled ACP task through progress, artifact publication, handoff and owner acceptance',async()=>{
 const root=await mkdtemp(join(tmpdir(),'synauta-v02-flow-'));const registration=await runners.create('Synthetic full flow');const credentialFile=join(root,'credential');await writeFile(credentialFile,registration.credential,{mode:0o600});
 const models=[];for(const name of ['Author','Reviewer'])models.push(await store.createModel({name,kind:'agent',adapter:'external-agent',providerRef:'external',model:'fixture',executionTarget:'runner:'+registration.runner.id}));
 const connection={server:'http://localhost',credentialFile,stateDirectory:join(root,'state'),instances:models.map(m=>({id:m.id}))};
 const executor=new AcpExecutor({connection,agents:models.map(m=>({instanceId:m.id,command:process.execPath,args:[fileURLToPath(new URL('../../../../packages/acp/test/fixture.mjs',import.meta.url))],cwd:root}))},async()=>({outcome:{outcome:'cancelled'}}));
 const files=new AttachmentService(pool,store.ownerId,new LocalAttachmentStorage(join(root,'files'))),app=createApp({ownerToken:'f'.repeat(64),store,attachments:files,ready:async()=>{}});
 let lostFile=false;const fetcher:typeof fetch=async(input,init)=>{const response=await app.request(String(input),init);if(String(input).endsWith('/files')&&!lostFile){lostFile=true;throw new Error('Lost upload response');}return response;};const client=new RunnerClient(connection,executor,fetcher);
 try {
  await executor.start();await client.register();const room=await store.createRoom({title:'Complete connector fixture',mode:'collaborative'});
  const author=await store.addParticipant(room.id,{modelId:models[0]!.id,handle:'author',displayName:'Author',position:0});await store.addParticipant(room.id,{modelId:models[1]!.id,handle:'peer',displayName:'Reviewer',position:1});
  const schedule=await store.tasks.saveSchedule(room.id,null,ScheduleDefinition.parse({request:TaskRequest.parse({title:'Weekly proposal',instructions:'fixture:artifacts',participantId:author.id}),calendar:{kind:'daily',time:'09:00',timezone:'UTC'}}),randomUUID());
  // Advance only this synthetic schedule to a due instant; the real scheduler admits it.
  const due=new Date(Math.floor((Date.now()-120000)/60000)*60000);const definition={...schedule.definition,calendar:{kind:'once',timezone:'UTC',localDateTime:due.toISOString().slice(0,16)}};await pool.query('UPDATE task_schedules SET next_due_at=$2,definition=$3 WHERE id=$1',[schedule.id,due,JSON.stringify(definition)]);await store.tasks.tick();
  const task=(await store.tasks.list(room.id,'tasks',{limit:50})).items[0]!;expect(await client.once()).toBe(true);
  let detail=await store.tasks.detail(room.id,task.id,{limit:50});expect(detail.children).toHaveLength(1);expect(detail.task.active).toBe(true);
  const reply=detail.messages.find(m=>m.authorKind==='participant')!;expect(reply.attachments).toHaveLength(1);expect((await files.bytes(reply.attachments[0]!.id)).bytes.toString()).toContain('# Synthetic proposal');expect(detail.children[0]!.attachmentIds).toEqual([reply.attachments[0]!.id]);
  expect((await workStatus(store,room.id)).find(w=>w.participantId===author.id)!.report!.summary).toBe('Writing the synthetic proposal');expect(detail.events.some(e=>e.type==='artifacts_published')).toBe(true);
  expect(await client.once()).toBe(true);detail=await store.tasks.detail(room.id,task.id,{limit:50});expect(detail.task.state).toBe('reply_received');await store.tasks.action(room.id,task.id,'complete',randomUUID());expect((await store.tasks.detail(room.id,task.id,{limit:50})).task.state).toBe('completed');
  expect((await store.history(room.id)).messages.some(m=>m.body==='Reviewed the shared proposal attachment.')).toBe(true);
 }finally{client.stop();await executor.close();await rm(root,{recursive:true,force:true});}
});
it('validates artifact checksums, upload replay identity, output capability and successful publication',async()=>{
 const {runner}=await setup(true);const root=await mkdtemp(join(tmpdir(),'synauta-artifact-test-'));const files=new AttachmentService(pool,store.ownerId,new LocalAttachmentStorage(root));const app=createApp({ownerToken:'f'.repeat(64),store,attachments:files,ready:async()=>{}});const work=(await runners.claim(runner.runner.id,randomUUID())).work!;
 const key=randomUUID(),bytes=Buffer.from('Report'),hash=createHash('sha256').update(bytes).digest('hex');
 const upload=(changes:Record<string,string>={})=>app.request(`/v1/runs/${work.lease.runId}/files`,{method:'POST',headers:{authorization:'Bearer '+runner.credential,'x-synauta-fence':String(work.lease.fencingToken),'x-synauta-file-key':key,'x-synauta-filename':'report.txt','x-synauta-file-size':String(bytes.length),'x-synauta-file-sha256':hash,...changes},body:bytes});
 try {
  expect((await upload({'x-synauta-file-sha256':'0'.repeat(64)})).status).toBe(409);const response=await upload();expect(response.status).toBe(200);const file=await response.json() as {id:string};expect((await upload()).status).toBe(200);expect((await upload({'x-synauta-file-sha256':'1'.repeat(64)})).status).toBe(409);
  await runners.complete(runner.runner.id,CompletePost.parse({runId:work.lease.runId,fencingToken:work.lease.fencingToken,status:'failed',attachmentIds:[file.id]}));expect((await files.get(file.id)).attachment.messageId).toBeNull();expect((await upload()).status).toBe(409);
  const legacy=await setup();const lw=(await runners.claim(legacy.runner.runner.id,randomUUID())).work!;const rejected=await app.request(`/v1/runs/${lw.lease.runId}/files`,{method:'POST',headers:{authorization:'Bearer '+legacy.runner.credential,'x-synauta-fence':String(lw.lease.fencingToken),'x-synauta-file-key':randomUUID(),'x-synauta-filename':'report.txt','x-synauta-file-size':'0'},body:''});expect(rejected.status).toBe(409);
 }finally{await rm(root,{recursive:true,force:true});}
});

it('serializes concurrent progress and reply events and keeps optional report failure from aborting work',async()=>{
 for(const rejectReport of [false,true]) {
  const {runner,instance,room}=await setup();const root=await mkdtemp(join(tmpdir(),'synauta-progress-queue-'));const credentialFile=join(root,'credential');await writeFile(credentialFile,runner.credential,{mode:0o600});
  const app=createApp({ownerToken:'f'.repeat(64),store,ready:async()=>{}});let rejected=false;
  const fetcher:typeof fetch=async(input,init)=>{if(rejectReport&&!rejected&&String(input).endsWith('/events')&&JSON.parse(String(init?.body)).event.type==='work_status'){rejected=true;return new Response('{}',{status:409});}return app.request(String(input),init);};
  const client=new RunnerClient({server:'http://localhost',credentialFile,stateDirectory:root,instances:[{id:instance.id}]},{features:()=>['work-status'],capabilities:()=>caps,execute:async(_w,signal,emit,_download,report)=>{
   await Promise.all([emit('Public text'),report!({state:'working',summary:'In progress'}),report!({state:'blocked',summary:'Waiting for feedback'}),emit(' More text')]);expect(signal.aborted).toBe(false);
   return {text:'Successful result',nativeSession:null,resumed:false,usage:null,replyRequests:[],files:[]};
  }},fetcher);
  try{await client.register();expect(await client.once()).toBe(true);expect((await store.listRuns(room.id))[0]!.status).toBe('succeeded');}finally{client.stop();await rm(root,{recursive:true,force:true});}
 }
});
it('enforces per-turn artifact count and total bytes before accepting another upload',async()=>{
 const {runner}=await setup(true),root=await mkdtemp(join(tmpdir(),'synauta-artifact-limits-'));const files=new AttachmentService(pool,store.ownerId,new LocalAttachmentStorage(root));const app=createApp({ownerToken:'f'.repeat(64),store,attachments:files,ready:async()=>{}});const work=(await runners.claim(runner.runner.id,randomUUID())).work!;
 const send=(size='0')=>app.request(`/v1/runs/${work.lease.runId}/files`,{method:'POST',headers:{authorization:'Bearer '+runner.credential,'x-synauta-fence':String(work.lease.fencingToken),'x-synauta-file-key':randomUUID(),'x-synauta-filename':'empty.txt','x-synauta-file-size':size},body:''});
 try{expect((await send(String(21*1024*1024))).status).toBe(409);for(let i=0;i<8;i++)expect((await send()).status).toBe(200);expect((await send()).status).toBe(409);}finally{await rm(root,{recursive:true,force:true});}
});

it.each(['0.4.0','0.4.1','0.4.2','0.4.3','0.4.4','0.4.5','0.4.6','0.4.99'])('recovers one active claim on %s across a mixed rollout and rejected reconnects',async version=>{
  const {runner,room,instance}=await setup();
  const id=runner.runner.id,requestId=randomUUID();
  const register=(version:string)=>runners.register(id,{protocol:'v1',software:{...testSoftware,version},
    features:['execution-timing'],instances:[{id:instance.id,capabilities:caps}],repositoryBindings:[]});
  await register(version);
  const {lease}= (await runners.claim(id,requestId)).work!;
  const fence={runId:lease.runId,fencingToken:lease.fencingToken};
  const heartbeat=()=>runners.control(id,{runnerId:id,leases:[fence]});
  const expiry=async()=> (await pool.query('SELECT lease_expires_at::text AS expiry FROM runs WHERE id=$1',[lease.runId])).rows[0].expiry;
  const original=await expiry();
  // A row left by the old server cannot keep working from the cached report.
  await pool.query("UPDATE runners SET software=jsonb_set(software,'{version}','\"0.3.9\"') WHERE id=$1",[id]);
  await expect(heartbeat()).rejects.toMatchObject({code:'runner_unsupported'});
  await expect(runners.claim(id,requestId,true)).rejects.toMatchObject({code:'runner_unsupported'});
  const peer=await setup();
  expect((await runners.claim(peer.runner.runner.id,randomUUID())).work).not.toBeNull();
  for(const bad of ['0.3.9','0.5.0']){
    await expect(register(bad)).rejects.toMatchObject({code:'runner_unsupported'});
    await expect(heartbeat()).rejects.toMatchObject({code:'runner_unsupported'});
  }
  expect(await expiry()).toBe(original);
  await register(version);
  expect((await heartbeat()).leases).toMatchObject([fence]);
  expect((await runners.claim(id,requestId,true)).work?.lease).toMatchObject(fence);
  const completion=CompletePost.parse({...fence,status:'succeeded',text:'Resumed once'});
  await runners.complete(id,completion);
  await runners.complete(id,completion);
  expect((await store.history(room.id)).messages.filter(m=>m.body==='Resumed once')).toHaveLength(1);
});
