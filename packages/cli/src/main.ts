#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { BUILD_INFO, RUNNER_POLICY, EntityId, MessageAccepted, RunView } from '@synauta/contracts';

const help = `Synauta room and runner commands

  acp connect --config FILE
  acp check --config FILE
  acp setup --server URL --code CODE
  acp setup --resume DIRECTORY
  governance validate [DIRECTORY] (offline; no owner credentials)
  status
  version
  --version
  upgrade [--yes]
  runner upgrade [--yes] (compatibility alias)
  runner service install --config FILE [--yes]
  runner list
  runner create --name NAME --credential-out FILE
  runner rotate --runner ID --credential-out FILE
  runner revoke --runner ID
  model list
  agent add --name NAME --runner ID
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
  if (process.argv[2] === 'governance') {
    const args = process.argv.slice(3);
    if (args[0] !== 'validate' || args.length > 2 || args[1]?.startsWith('-')) throw new Error('Use synauta governance validate [directory]');
    const { validateGovernanceDirectory } = await import('./governance.js');
    const result = await validateGovernanceDirectory(args[1] ?? 'governance');
    console.info(JSON.stringify(result.ok ? { valid: true, workspace: result.snapshot.charter.workspace, goals: result.snapshot.goals.length } : { valid: false, issues: result.issues }, null, 2));
    if (!result.ok) process.exitCode = 1;
    return;
  }
  const {values, positionals} = parseArgs({allowPositionals: true, strict: true, options: {
    yes: {type:'boolean'}, version:{type:'boolean'}, help: {type: 'boolean'}, name: {type: 'string'}, model: {type: 'string'}, title: {type: 'string'}, room: {type: 'string'},
    handle: {type: 'string'}, position: {type: 'string'}, text: {type: 'string'}, run: {type: 'string'}, after: {type: 'string'}, limit: {type: 'string'},
    config:{type:'string'}, server:{type:'string'}, code:{type:'string'}, resume:{type:'string'}, check:{type:'boolean'}, runner: {type:'string'}, 'credential-out':{type:'string'}, 'request-id': {type: 'string'}, 'no-wait': {type: 'boolean'}
  }});
  if(values.version){console.info(BUILD_INFO.version);return;}
  if (values.help || positionals.length === 0) { console.info(help); return; }
  if(positionals.join(' ')==='version'){
    if(Object.keys(values).length)throw new Error('Use synauta version without options');
    console.info(`Synauta ${BUILD_INFO.version}${BUILD_INFO.dirty?' (development build)':''}${process.env.SYNAUTA_CANDIDATE?` (candidate ${process.env.SYNAUTA_CANDIDATE})`:''}${process.env.SYNAUTA_HOME?`\nHome: ${process.env.SYNAUTA_HOME}`:''}\nCommit: ${BUILD_INFO.commit}\nBuilt: ${BUILD_INFO.buildTime}\nRunner protocol: v${RUNNER_POLICY.protocol.min}–v${RUNNER_POLICY.protocol.max}`);return;
  }
  const required = (key: keyof typeof values) => { const value = values[key]; if (typeof value !== 'string' || !value) throw new Error(`Missing --${key}`); return value; };
  const id = (key: 'room' | 'run' | 'model' | 'runner') => EntityId.parse(required(key));
  if(['upgrade','runner upgrade'].includes(positionals.join(' '))){if(Object.keys(values).some(key=>key!=='yes'))throw new Error('Use synauta upgrade [--yes]');const {upgradeRunner}=await import('./upgrade.js');await upgradeRunner(Boolean(values.yes));return;}
  if(positionals.join(' ')==='runner service install'){if(Object.keys(values).some(key=>!['yes','config'].includes(key)))throw new Error('Use runner service install --config FILE [--yes]');const {installService}=await import('./upgrade.js');await installService(required('config'),Boolean(values.yes));return;}
  if(values.yes)throw new Error('--yes is only accepted for an explicit upgrade or service installation');
  if (positionals.join(' ') === 'acp setup') {
    if (Object.keys(values).some(key => !['server','code','resume'].includes(key)) || values.resume && (values.server || values.code)) throw new Error('Use acp setup --server URL --code CODE, or acp setup --resume DIRECTORY');
    const {setupAcp, runAcp} = await import('@synauta/acp');
    const file = await setupAcp({...values.server ? {server:values.server} : {},...values.code ? {code:values.code} : {},...values.resume ? {resume:values.resume} : {}});
    // Prefer a background service: the connection then survives closing the
    // terminal and restarting the computer. Interactive permission prompts need
    // the foreground mode, which stays one answer away.
    const {serviceSupported,installService} = await import('./upgrade.js');
    const unsupported = serviceSupported();
    if (unsupported) console.info(`${unsupported} Running in this terminal instead.`);
    else if (process.stdin.isTTY) {
      const {createInterface} = await import('node:readline/promises');
      const prompt = createInterface({input: process.stdin, output: process.stdout});
      let answer: string;
      try { answer = (await prompt.question('Run this connection in the background, so it keeps working after you close this terminal or restart? In the background, steps your agent wants you to approve in the terminal are declined; choose no to keep approving them here. yes/no [yes] ')).trim().toLowerCase(); } finally { prompt.close(); }
      if (answer === '' || answer === 'y' || answer === 'yes') { await installService(file, true); return; }
      console.info('Running in this terminal. To move it to the background later: synauta runner service install --config '+JSON.stringify(file)+' --yes');
    }
    await runAcp(file); return;
  }
  if (positionals.join(' ') === 'acp connect' || positionals.join(' ') === 'acp check') {
    if (Object.keys(values).some(key => key !== 'config')) throw new Error('ACP commands accept only --config');
    const {runAcp} = await import('@synauta/acp');
    await runAcp(required('config'), positionals[1] === 'check'); return;
  }
  if(positionals.join(' ')==='runner') throw new Error('Synauta does not start agents. Connect your existing agent using the external-agent protocol.');
  if(values.check || values.server || values.config || values.code || values.resume)throw new Error('Use acp setup or acp connect to configure an existing-agent connection');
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
    case 'agent add': result = await request('/v1/models', {name: required('name'), executionTarget: 'runner:' + id('runner')}); break;
    case 'room list': result = await request('/v1/rooms'); break;
    case 'room create': result = await request('/v1/rooms', {title: required('title')}); break;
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
