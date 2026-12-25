#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { BUILD_INFO, FINISH_BRANCHES, RUNNER_POLICY, EntityId, MessageAccepted, RunView } from '@synauta/contracts';
import { planRequest, planSummary, seatId } from './plan.js';
import { turnSeconds, withTimeLeft } from './turns.js';

const help = `Synauta room and runner commands

  login URL
  login [URL] --assistant [--name NAME] [--yes]   sign in an assistant that acts for you, with only the rooms and permissions you choose in the browser; --yes replaces the one signed in here
  logout [--assistant]
  work start --room ROOM --maker HANDLE --reviewer HANDLE --brief FILE [--title TITLE] [--plan-first] [--finish TEXT [--finish-repository REPOSITORY]] [--turn-hours HOURS]
  work start --room ROOM --playbook review --reviewer HANDLE[,HANDLE] --brief FILE [--title TITLE]
  work list [--room ROOM]
  work show --item ID | --plan ID   a work item with its running turn's time left, or a plan's items with status, outcome, roles and dependencies
  work plan --room ROOM --planner HANDLE --goal FILE [--title TITLE]   a planner agent proposes the items for a goal or plan document
  work plan --plan ID --text NOTE   ask the planner to revise the proposed items
  work note --item ID --text TEXT
  work accept|send-back|answer --item ID [--text TEXT]
  work stop --item ID
  work extend-turn --item ID --minutes N   give the running turn more time, without stopping it
  work guide --item ID --text TEXT   add guidance to the running turn; the agent receives it while it works
  connect URL [--approvals synauta|terminal] [--foreground]   connect or reconnect this computer; approve it in your browser
  acp connect --config FILE
  acp check --config FILE [--reply]   --reply also asks each agent for a one-word reply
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
  room create --title TITLE [--mode collaborative|human-led]
  room mode --room ID --mode collaborative|human-led   collaborative rooms let agents hand work to each other and run work items
  participant list --room ID
  participant add --room ID --model ID --handle HANDLE --name NAME [--position N]
  say --room ID --text TEXT [--request-id KEY] [--no-wait]
  history --room ID [--after SEQ] [--limit N]
  runs --room ID
  export --room ID
  stop --run ID
  retry --run ID [--request-id KEY] [--no-wait]

After synauta login, commands use that server and sign-in. With --assistant, any
command that uses a server uses the assistant's sign-in instead, and never yours; without your own
sign-in here, they use the assistant's. Otherwise configure
SYNAUTA_URL (default http://127.0.0.1:18790) and SYNAUTA_OWNER_TOKEN_FILE
(default .local/secrets/owner-token); setting either uses the owner key.
ROOM is a room ID or its exact title.
Remote URLs require HTTPS. Output is JSON except export, which writes Markdown to stdout.
A failed request is never automatically resent.
Persist the request key shown on stderr to safely retry a message after a lost response.`;

async function main() {
  const {values, positionals} = parseArgs({allowPositionals: true, strict: true, options: {
    yes: {type:'boolean'}, assistant: {type:'boolean'}, version:{type:'boolean'}, help: {type: 'boolean'}, name: {type: 'string'}, model: {type: 'string'}, title: {type: 'string'}, room: {type: 'string'},
    handle: {type: 'string'}, position: {type: 'string'}, text: {type: 'string'}, run: {type: 'string'}, after: {type: 'string'}, limit: {type: 'string'},
    config:{type:'string'}, reply:{type:'boolean'}, mode:{type:'string'}, server:{type:'string'}, code:{type:'string'}, resume:{type:'string'}, foreground:{type:'boolean'}, approvals:{type:'string'}, check:{type:'boolean'}, runner: {type:'string'}, 'credential-out':{type:'string'}, 'request-id': {type: 'string'}, 'no-wait': {type: 'boolean'}, maker: {type: 'string'}, reviewer: {type: 'string'}, brief: {type: 'string'}, playbook: {type: 'string'}, 'plan-first': {type: 'boolean'}, finish: {type: 'string'}, 'finish-repository': {type: 'string'}, item: {type: 'string'}, plan: {type: 'string'}, planner: {type: 'string'}, goal: {type: 'string'}, 'turn-hours': {type: 'string'}, minutes: {type: 'string'}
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
  if(values.yes&&!(positionals[0]==='login'&&values.assistant))throw new Error('--yes is only accepted for an explicit upgrade or service installation');
  // Setup codes were removed: a computer connects, or reconnects, only by browser approval.
  if (values.code !== undefined) throw new Error(`Setup codes were removed. On this computer run: ${(await import('@synauta/runner')).commandName()} connect URL, and approve it in your browser.`);
  // `connect URL`: this computer asks to connect, and you approve it in your signed-in browser.
  const device = positionals[0] === 'connect' && positionals.length <= 2;
  if (device) {
    if (Object.keys(values).some(key => !['server','foreground','approvals'].includes(key)) || positionals[1] && values.server) throw new Error('Use connect URL [--approvals synauta|terminal] [--foreground]');
    if (positionals[1]) values.server = positionals[1];
  }
  if (device || positionals.join(' ') === 'acp setup') {
    if (!device && (Object.keys(values).some(key => !['resume','foreground'].includes(key)) || !values.resume)) throw new Error('Use connect URL, or acp setup --resume DIRECTORY');
    if (values.approvals !== undefined && !['synauta','terminal'].includes(values.approvals)) throw new Error('--approvals must be synauta or terminal');
    const {setupAcp, runAcp, retireSetups} = await import('@synauta/acp');
    const {commandName} = await import('@synauta/runner');
    const file = await setupAcp({...values.server ? {server:values.server} : {},...values.resume ? {resume:values.resume} : {},...values.approvals ? {approvals:values.approvals as 'synauta'|'terminal'} : {}});
    // A background service survives closing the terminal and restarting the
    // computer. Steps an agent asks to approve in a terminal need the foreground.
    const {serviceSupported,installService,retireReplacedServices,restartService} = await import('./upgrade.js');
    const unsupported = values.foreground ? null : serviceSupported();
    // Agents added to an existing connection start when its service restarts.
    if (!values.foreground && !unsupported && await restartService(file)) { await retireSetups(file); console.info('Done. The connection restarted in the background with its new agents or credential.'); return; }
    if (!values.foreground && !unsupported) {
      await installService(file, true, true);
      await retireReplacedServices(file);
      await retireSetups(file);
      const {loadAcpConfig} = await import('@synauta/acp');
      console.info(loadAcpConfig(file).approvals === 'synauta'
        ? 'Done. The connection runs in the background and starts again after a restart. You can close this terminal.\nWhen an agent asks you to approve a step, answer it in Synauta.'
        : `Done. The connection runs in the background and starts again after a restart.\nIn the background, steps your agents ask you to approve are declined. To approve them, run: ${commandName()} acp stop, then ${commandName()} acp connect --config ${JSON.stringify(file)}`);
      return;
    }
    if (unsupported) console.info(`${unsupported} Running in this terminal instead.`);
    await retireSetups(file);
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
    if (Object.keys(values).some(key => key !== 'config' && !(key === 'reply' && positionals[1] === 'check'))) throw new Error('ACP commands accept only --config (and acp check --reply)');
    const {runAcp} = await import('@synauta/acp');
    await runAcp(required('config'), positionals[1] === 'check', values.reply === true); return;
  }
  if (positionals[0] === 'login' || positionals.join(' ') === 'logout') {
    const kind = values.assistant ? 'assistant' : 'owner', signIn = positionals[0] === 'login';
    if (Object.keys(values).some(key => key !== 'assistant' && !(signIn && values.assistant && ['name', 'yes'].includes(key))) || positionals.length > 2 || (signIn && !values.assistant && positionals.length !== 2)) throw new Error('Use synauta login URL, synauta login [URL] --assistant [--name NAME] [--yes], or synauta logout [--assistant]');
    const {login, logout, savedLogin} = await import('./login.js');
    if (!signIn) { await logout(kind); return; }
    if (!values.assistant) { await login(positionals[1]!); return; }
    // Beside a sign-in that is already here, the assistant uses the same server.
    const server = positionals[1] ?? (await savedLogin('assistant') ?? await savedLogin())?.server;
    if (!server) throw new Error('Add the address of your Synauta server: synauta login URL --assistant');
    const name = (values.name ?? 'Assistant').trim();
    if (!name || name.length > 80 || /\p{C}/u.test(name)) throw new Error('--name must be 1 to 80 characters on one line');
    await login(server, {assistant: {name}, ...values.yes ? {confirm: async () => true} : {}});
    return;
  }
  if(positionals.join(' ')==='runner') throw new Error('Synauta does not start agents. Connect your existing agent using the external-agent protocol.');
  if(values.check || values.server || values.config || values.resume || values.foreground || values.approvals)throw new Error('Use acp setup or acp connect to configure an existing-agent connection');
  // A browser-approved sign-in (synauta login) unless the owner key is configured explicitly.
  const {savedLogin} = await import('./login.js');
  // --assistant never falls back to the owner's access: without an assistant's sign-in the command stops.
  const assistant = values.assistant || !(process.env.SYNAUTA_URL || process.env.SYNAUTA_OWNER_TOKEN_FILE) ? await savedLogin('assistant') : null;
  if (values.assistant && !assistant) throw new Error('No assistant is signed in on this computer. Run synauta login URL --assistant.');
  const saved = values.assistant ? assistant : process.env.SYNAUTA_URL || process.env.SYNAUTA_OWNER_TOKEN_FILE ? null : await savedLogin() ?? assistant;
  delete values.assistant;
  const url = new URL(saved?.server ?? process.env.SYNAUTA_URL ?? 'http://127.0.0.1:18790');
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash || !['https:', 'http:'].includes(url.protocol) || (url.protocol === 'http:' && !loopback)) throw new Error('Use HTTPS or a loopback URL without embedded credentials');
  let token = saved?.token ?? '';
  if (!saved) {
    try { token = (await readFile(process.env.SYNAUTA_OWNER_TOKEN_FILE ?? '.local/secrets/owner-token', 'utf8')).trim(); }
    catch { throw new Error('Not signed in. Run synauta login URL, or set SYNAUTA_OWNER_TOKEN_FILE.'); }
    if (!/^[a-f0-9]{64}$/.test(token)) throw new Error('Invalid owner token file');
  }
  async function request(path: string, body?: object, key?: string, markdown = false, method?: 'PATCH'): Promise<unknown> {
    let response: Response;
    try {
      response = await fetch(new URL(path, url), {
        method: method ?? (body === undefined ? 'GET' : 'POST'), redirect: 'error', signal: AbortSignal.timeout(10000),
        headers: {authorization: `Bearer ${token}`, ...(body ? {'content-type': 'application/json'} : {}), ...(key ? {'idempotency-key': key} : {})},
        ...(body ? {body: JSON.stringify(body)} : {})
      });
    } catch { throw new Error('Connection failed; no automatic resend was attempted. Reuse the request key if retrying.'); }
    if (!response.ok) {
      if (response.status === 401 && saved) throw new Error(`The sign-in was revoked or expired. Run synauta login${saved === assistant ? ' --assistant' : ''} again.`);
      const payload: unknown = await response.json().catch(() => null);
      const code = payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string' && /^[a-z_]+$/.test(payload.error) ? payload.error : 'request_failed';
      // A refusal of an assistant says in plain words what the owner can do.
      if (code.startsWith('assistant_') && payload && typeof payload === 'object' && 'message' in payload && typeof payload.message === 'string') throw new Error(payload.message);
      const hint = code === 'work_needs_collaborative_room' ? `. Work items need a collaborative room: ${(await import('@synauta/runner')).commandName()} room mode --room ID --mode collaborative` : '';
      throw new Error(`${code} (HTTP ${response.status})${hint}`);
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
  /** ROOM is an ID or an exact title. */
  async function room() {
    const value = required('room');
    if (EntityId.safeParse(value).success) return value;
    const rooms = (await request('/v1/rooms')) as {id: string; title: string; status: string}[];
    const matches = rooms.filter(r => r.title === value && r.status !== 'archived');
    if (matches.length !== 1) throw new Error(matches.length ? 'Several rooms have that title; use its ID' : 'No room has that title');
    return matches[0]!.id;
  }
  async function work(action: string): Promise<unknown> {
    const item = () => EntityId.parse(required('item'));
    const allowed = (...keys: string[]) => { const extra = Object.keys(values).filter(k => !keys.includes(k)); if (extra.length) throw new Error(`work ${action} does not take --${extra[0]}`); };
    switch (action) {
      case 'start': {
        allowed('room', 'maker', 'reviewer', 'brief', 'title', 'playbook', 'plan-first', 'finish', 'finish-repository', 'turn-hours');
        const playbook = (values.playbook ?? 'make-and-review').replaceAll('-', '_');
        if (!['make_and_review', 'review'].includes(playbook)) throw new Error('--playbook must be make-and-review or review');
        const roomId = await room();
        const seats = (await request(`/v1/rooms/${roomId}/participants`)) as {id: string; handle: string; enabled: boolean}[];
        const seat = (handle: string) => { const found = seats.find(s => s.handle === handle.replace(/^@/, '') && s.enabled); if (!found) throw new Error(`No enabled participant @${handle.replace(/^@/, '')} in this room`); return found.id; };
        const brief = (await readFile(required('brief'), 'utf8')).trim();
        if (!brief) throw new Error('The brief file is empty');
        const title = values.title ?? brief.split('\n')[0]!.replace(/^#+\s*/, '').slice(0, 200);
        return request(`/v1/rooms/${roomId}/work`, {title, brief, playbook, reviewerIds: required('reviewer').split(',').map(seat),
          ...(playbook === 'make_and_review' ? {makerId: seat(required('maker')), planFirst: Boolean(values['plan-first']), finishInstruction: values.finish ?? null,
            finishTarget: values['finish-repository'] ? {kind: 'repository', repository: values['finish-repository'], branch: FINISH_BRANCHES[0]} : null} : {}),
          ...(values['turn-hours'] ? {limits: {turnSeconds: turnSeconds(values['turn-hours'])}} : {})});
      }
      case 'list': allowed('room'); return request(values.room ? `/v1/rooms/${await room()}/work` : '/v1/work');
      case 'show': {
        allowed('item', 'plan');
        if (values.plan && values.item) throw new Error('Use --item or --plan, not both');
        if (!values.plan) return withTimeLeft(await request(`/v1/work/${item()}`) as Parameters<typeof withTimeLeft>[0]);
        const plan = await request(`/v1/plans/${EntityId.parse(values.plan)}`) as Parameters<typeof planSummary>[0] & {roomId: string};
        return planSummary(plan, (await request(`/v1/rooms/${plan.roomId}/participants`)) as Parameters<typeof planSummary>[1]);
      }
      case 'plan': {
        if (values.plan) { allowed('plan', 'text'); return request(`/v1/plans/${EntityId.parse(values.plan)}/revise`, {note: required('text')}); }
        allowed('room', 'planner', 'goal', 'title');
        const roomId = await room();
        const seats = (await request(`/v1/rooms/${roomId}/participants`)) as {id: string; handle: string; enabled: boolean}[];
        return request(`/v1/rooms/${roomId}/plans`, planRequest(await readFile(required('goal'), 'utf8'), seatId(seats, required('planner')), values.title));
      }
      case 'note': allowed('item', 'text'); return request(`/v1/work/${item()}/notes`, {note: required('text')});
      case 'stop': allowed('item'); return request(`/v1/work/${item()}/stop`, {});
      case 'extend-turn': {
        allowed('item', 'minutes');
        const minutes = Number(required('minutes'));
        if (!Number.isInteger(minutes) || minutes < 5 || minutes > 240) throw new Error('--minutes must be a whole number from 5 to 240');
        return withTimeLeft({item: await request(`/v1/work/${item()}/extend-turn`, {minutes}) as Parameters<typeof withTimeLeft>[0]['item']});
      }
      case 'guide': allowed('item', 'text'); return request(`/v1/work/${item()}/guidance`, {text: required('text')});
      case 'accept': case 'send-back': case 'answer':
        allowed('item', 'text');
        return request(`/v1/work/${item()}/decision`, {decision: action.replace('-', '_'), note: values.text ?? ''});
      default: throw new Error('Unknown work command; use --help');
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
    case 'room create': result = await request('/v1/rooms', {title: required('title'), ...(values.mode === undefined ? {} : {mode: roomMode(values.mode)})}); break;
    case 'room mode': result = await request(`/v1/rooms/${id('room')}`, {mode: roomMode(required('mode'))}, undefined, false, 'PATCH'); break;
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
    default: {
      if (positionals[0] !== 'work') throw new Error('Unknown command; use --help');
      result = await work(positionals.slice(1).join(' '));
    }
  }
  console.info(JSON.stringify(result, null, 2));
}
try { await main(); }
catch (error) {
  // Filesystem errors can contain personal paths; schema errors may quote private input.
  // A system error code (such as ENOENT) names the failure without the path.
  const code = error instanceof Error && 'code' in error && typeof error.code === 'string' && /^[A-Z][A-Z0-9_]{1,40}$/.test(error.code) ? ` (${error.code})` : '';
  const safe = error instanceof Error && !('code' in error) && error.name !== 'ZodError' ? error.message : `Invalid command, configuration or server response${code}`;
  console.error(safe); process.exitCode = 1;
}

/** The CLI's words for a room mode, as the web shows them. */
export function roomMode(value: string): 'collaborative' | 'human_only' {
  if (value === 'collaborative') return 'collaborative';
  if (['human-led', 'human_only', 'human-only'].includes(value)) return 'human_only';
  throw new Error('--mode must be collaborative or human-led');
}
