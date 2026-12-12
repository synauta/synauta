#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { BUILD_INFO, RUNNER_POLICY, EntityId, MessageAccepted, RunView } from '@synauta/contracts';

const help = `Synauta room and runner commands

  connect [URL] [--approvals synauta|terminal] [--foreground]
  acp connect --config FILE
  acp check --config FILE
  acp setup --server URL --code CODE [--approvals synauta|terminal] [--foreground]
  acp setup --resume DIRECTORY [--foreground]
  acp approvals synauta|terminal --config FILE
  acp start
  acp stop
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
  const {values, positionals} = parseArgs({allowPositionals: true, strict: true, options: {
    yes: {type:'boolean'}, version:{type:'boolean'}, help: {type: 'boolean'}, name: {type: 'string'}, model: {type: 'string'}, title: {type: 'string'}, room: {type: 'string'},
    handle: {type: 'string'}, position: {type: 'string'}, text: {type: 'string'}, run: {type: 'string'}, after: {type: 'string'}, limit: {type: 'string'},
    config:{type:'string'}, server:{type:'string'}, code:{type:'string'}, resume:{type:'string'}, foreground:{type:'boolean'}, approvals:{type:'string'}, check:{type:'boolean'}, runner: {type:'string'}, 'credential-out':{type:'string'}, 'request-id': {type: 'string'}, 'no-wait': {type: 'boolean'}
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
  // `connect URL`: this computer asks to connect, and you approve it in your signed-in browser.
  const device = positionals[0] === 'connect' && positionals.length <= 2;
  if (device) {
    if (Object.keys(values).some(key => !['server','foreground','approvals'].includes(key)) || positionals[1] && values.server) throw new Error('Use connect URL [--approvals synauta|terminal] [--foreground]');
    if (positionals[1]) values.server = positionals[1];
  }
  if (device || positionals.join(' ') === 'acp setup') {
    if (!device && (Object.keys(values).some(key => !['server','code','resume','foreground','approvals'].includes(key)) || values.resume && (values.server || values.code || values.approvals))) throw new Error('Use acp setup --server URL --code CODE, or acp setup --resume DIRECTORY');
    if (values.approvals !== undefined && !['synauta','terminal'].includes(values.approvals)) throw new Error('--approvals must be synauta or terminal');
    const {setupAcp, runAcp} = await import('@synauta/acp');
    const {commandName} = await import('@synauta/runner');
    const file = await setupAcp({...device ? {device:true} : {},...values.server ? {server:values.server} : {},...values.code ? {code:values.code} : {},...values.resume ? {resume:values.resume} : {},...values.approvals ? {approvals:values.approvals as 'synauta'|'terminal'} : {}});
    // A background service survives closing the terminal and restarting the
    // computer. Steps an agent asks to approve in a terminal need the foreground.
    const {serviceSupported,installService,retireReplacedServices,restartService} = await import('./upgrade.js');
    const unsupported = values.foreground ? null : serviceSupported();
    // Agents added to an existing connection start when its service restarts.
    if (!values.foreground && !unsupported && await restartService(file)) { console.info('Done. The connection restarted in the background with the added agents.'); return; }
    if (!values.foreground && !unsupported) {
      await installService(file, true, true);
      await retireReplacedServices(file);
      const {loadAcpConfig} = await import('@synauta/acp');
      console.info(loadAcpConfig(file).approvals === 'synauta'
        ? 'Done. The connection runs in the background and starts again after a restart. You can close this terminal.\nWhen an agent asks you to approve a step, answer it in Synauta.'
        : `Done. The connection runs in the background and starts again after a restart.\nIn the background, steps your agents ask you to approve are declined. To approve them, run: ${commandName()} acp stop, then ${commandName()} acp connect --config ${JSON.stringify(file)}`);
      return;
    }
    if (unsupported) console.info(`${unsupported} Running in this terminal instead.`);
    await runAcp(file); return;
  }
  if (positionals[0] === 'acp' && positionals[1] === 'approvals') {
    const mode = positionals[2];
    if (positionals.length !== 3 || !['synauta','terminal'].includes(mode ?? '') || Object.keys(values).some(key => key !== 'config')) throw new Error('Use acp approvals synauta|terminal --config FILE');
    const {setApprovals} = await import('@synauta/acp');
    const {commandName} = await import('@synauta/runner');
    await setApprovals(required('config'), mode as 'synauta'|'terminal');
    console.info(`Saved. Restart the connection to apply it: ${commandName()} acp stop, then ${commandName()} acp start.`); return;
  }
  if (positionals.join(' ') === 'acp start' || positionals.join(' ') === 'acp stop') {
    if (Object.keys(values).length) throw new Error(`acp ${positionals[1]} takes no options`);
    const {controlServices} = await import('./upgrade.js');
    await controlServices(positionals[1] === 'start' ? 'start' : 'stop'); return;
  }
  if (positionals.join(' ') === 'acp connect' || positionals.join(' ') === 'acp check') {
    if (Object.keys(values).some(key => key !== 'config')) throw new Error('ACP commands accept only --config');
    const {runAcp} = await import('@synauta/acp');
    await runAcp(required('config'), positionals[1] === 'check'); return;
  }
  if(positionals.join(' ')==='runner') throw new Error('Synauta does not start agents. Connect your existing agent using the external-agent protocol.');
  if(values.check || values.server || values.config || values.code || values.resume || values.foreground || values.approvals)throw new Error('Use acp setup or acp connect to configure an existing-agent connection');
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
