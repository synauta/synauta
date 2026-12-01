#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { EntityId, MessageAccepted, RunView } from '@synauta/contracts';

const help = `Synauta room and runner commands

  status | providers
  runner --config FILE [--server HTTPS_URL] [--check]
  runner list
  runner create --name NAME --credential-out FILE
  runner rotate --runner ID --credential-out FILE
  runner revoke --runner ID
  model list
  model add --name NAME --provider REF --model PROVIDER_MODEL [--runner ID --adapter KIND]
  room list
  room create --title TITLE
  participant list --room ID
  participant add --room ID --model ID --handle HANDLE --name NAME [--position N]
  say --room ID --text TEXT [--request-id KEY] [--no-wait]
  history --room ID [--after SEQ] [--limit N]
  runs --room ID
  export --room ID
  stop --run ID
  retry --run ID [--request-id KEY] [--no-wait]

Configure SYNAUTA_URL (default http://127.0.0.1:18790) and
SYNAUTA_OWNER_TOKEN_FILE (default .local/secrets/owner-token).
Remote URLs require HTTPS. Output is JSON except export, which writes Markdown to stdout.
A failed request is never automatically resent.
Persist the request key shown on stderr to safely retry a message after a lost response.`;

async function main() {
  const {values, positionals} = parseArgs({allowPositionals: true, strict: true, options: {
    help: {type: 'boolean'}, name: {type: 'string'}, provider: {type: 'string'}, model: {type: 'string'}, title: {type: 'string'}, room: {type: 'string'},
    handle: {type: 'string'}, position: {type: 'string'}, text: {type: 'string'}, run: {type: 'string'}, after: {type: 'string'}, limit: {type: 'string'},
    config:{type:'string'}, server:{type:'string'}, check:{type:'boolean'}, runner: {type:'string'}, adapter:{type:'string'}, 'credential-out':{type:'string'}, 'repository-binding':{type:'string'}, 'request-id': {type: 'string'}, 'no-wait': {type: 'boolean'}
  }});
  if (values.help || positionals.length === 0) { console.info(help); return; }
  const required = (key: keyof typeof values) => { const value = values[key]; if (typeof value !== 'string' || !value) throw new Error(`Missing --${key}`); return value; };
  const id = (key: 'room' | 'run' | 'model' | 'runner') => EntityId.parse(required(key));
  if(positionals.join(' ')==='runner'){
    const config=values.config ?? process.env.SYNAUTA_RUNNER_CONFIG ?? join(homedir(),'.config','synauta','runner.json');
    const runner=await import('@synauta/runner');
    if(values.check)console.info(JSON.stringify(runner.checkRunner(config,values.server)));
    else await runner.startRunner(config,values.server);
    return;
  }
  if(values.check || values.server || values.config)throw new Error('--config, --server and --check apply only to the runner command');
  const url = new URL(process.env.SYNAUTA_URL ?? 'http://127.0.0.1:18790');
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash || !['https:', 'http:'].includes(url.protocol) || (url.protocol === 'http:' && !loopback)) throw new Error('Use HTTPS or a loopback URL without embedded credentials');
  const token = (await readFile(process.env.SYNAUTA_OWNER_TOKEN_FILE ?? '.local/secrets/owner-token', 'utf8')).trim();
  if (!/^[a-f0-9]{64}$/.test(token)) throw new Error('Invalid owner token file');
  async function request(path: string, body?: object, key?: string, markdown = false): Promise<unknown> {
    let response: Response;
    try {
      response = await fetch(new URL(path, url), {
        method: body === undefined ? 'GET' : 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
        headers: {authorization: `Bearer ${token}`, ...(body ? {'content-type': 'application/json'} : {}), ...(key ? {'idempotency-key': key} : {})},
        ...(body ? {body: JSON.stringify(body)} : {})
      });
    } catch { throw new Error('Connection failed; no automatic resend was attempted. Reuse the request key if retrying.'); }
    if (!response.ok) {
      const payload: unknown = await response.json().catch(() => null);
      const code = payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string' && /^[a-z_]+$/.test(payload.error) ? payload.error : 'request_failed';
      throw new Error(`${code} (HTTP ${response.status})`);
    }
    return markdown ? response.text() : response.json();
  }
  async function wait(ids: string[]) {
    const deadline = Date.now() + 15 * 60 * 1000;
    for (;;) {
      const states = await Promise.all(ids.map(async runId => RunView.parse(await request(`/v1/runs/${runId}`))));
      if (states.every(run => !['queued', 'running'].includes(run.status))) {
        if (states.some(run => run.status !== 'succeeded')) process.exitCode = 2;
        return states;
      }
      if (Date.now() >= deadline) throw new Error('Wait expired; queued/running work may still continue. Check runs before retrying.');
      await new Promise(resolve => setTimeout(resolve, 500));
    }
  }
  const command = positionals.join(' ');
  let result: unknown;
  switch (command) {
    case 'status': result = await request('/v1/status'); break;
    case 'providers': result = await request('/v1/providers'); break;
    case 'runner list': result=await request('/v1/runners'); break;
    case 'runner create':
    case 'runner rotate': {
      const output=required('credential-out');
      // Reserve the private destination first so issuing a credential cannot overwrite one.
      const file=await import('node:fs/promises').then(fs=>fs.open(output,'wx',0o600));
      try{const value=await request(command==='runner create'?'/v1/runners':`/v1/runners/${id('runner')}/rotate`,command==='runner create'?{name:required('name')}:{}) as {runner:unknown;credential:string};await file.writeFile(value.credential+'\n');result=value.runner;}finally{await file.close();}
      break;
    }
    case 'runner revoke': result=await request(`/v1/runners/${id('runner')}/revoke`,{}); break;
    case 'model list': result = await request('/v1/models'); break;
    case 'model add': result = await request('/v1/models', {name: required('name'), providerRef: required('provider'), model: required('model'),...(values.runner?{executionTarget:'runner:'+id('runner'),adapter:values.adapter??'openai-compatible',kind:values.adapter && values.adapter!=='openai-compatible'?'agent':'model'}:{})}); break;
    case 'room list': result = await request('/v1/rooms'); break;
    case 'room create': result = await request('/v1/rooms', {title: required('title'),...(values['repository-binding']?{repositoryBindingId:EntityId.parse(values['repository-binding'])}:{})}); break;
    case 'participant list': result = await request(`/v1/rooms/${id('room')}/participants`); break;
    case 'participant add': result = await request(`/v1/rooms/${id('room')}/participants`, {modelId: id('model'), handle: required('handle'), displayName: required('name'), position: Number(values.position ?? 0)}); break;
    case 'say': {
      const key = values['request-id'] ?? randomUUID(); console.error(`Request key: ${key}`);
      const accepted = MessageAccepted.parse(await request(`/v1/rooms/${id('room')}/messages`, {body: required('text')}, key));
      result = values['no-wait'] ? accepted : {...accepted, runs: await wait(accepted.runs.map(run => run.id)), history: await request(`/v1/rooms/${id('room')}/messages?after=${accepted.message.seq - 1}`)};
      break;
    }
    case 'history': {
      const query = new URLSearchParams({after: values.after ?? '0', limit: values.limit ?? '100'});
      result = await request(`/v1/rooms/${id('room')}/messages?${query}`); break;
    }
    case 'runs': result = await request(`/v1/rooms/${id('room')}/runs`); break;
    case 'export': process.stdout.write(await request(`/v1/rooms/${id('room')}/export`, undefined, undefined, true) as string); return;
    case 'stop': result = await request(`/v1/runs/${id('run')}/stop`, {}); break;
    case 'retry': {
      const key = values['request-id'] ?? randomUUID(); console.error(`Request key: ${key}`);
      const run = RunView.parse(await request(`/v1/runs/${id('run')}/retry`, {}, key));
      result = values['no-wait'] ? run : await wait([run.id]); break;
    }
    default: throw new Error('Unknown command; use --help');
  }
  console.info(JSON.stringify(result, null, 2));
}
try { await main(); }
catch (error) {
  // Filesystem errors can contain personal paths; schema errors may quote private input.
  const safe = error instanceof Error && !('code' in error) && error.name !== 'ZodError' ? error.message : 'Invalid command, configuration or server response';
  console.error(safe); process.exitCode = 1;
}
