#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { readFile, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { BUILD_INFO, RUNNER_POLICY, EntityId, MessageAccepted, RunView } from '@synauta/contracts';
import { CliError, errorAnswer, EXIT, printed, serverError, usage } from './answer.js';
import { isRoomCommand, roomMode, Rooms } from './rooms.js';

const help = `Synauta room and runner commands

  login URL
  login [URL] --assistant [--name NAME] [--yes]   sign in an assistant that acts for you, with only the rooms and permissions you choose in the browser; --yes replaces the one signed in here
  logout [--assistant]
  assistant setup [URL] [--name NAME] [--yes]   teach the agent programs on this computer to use Synauta for you: shows what it will write, asks, installs a skill and signs an assistant in
  assistant guide   print the skill, for a program that setup does not know
  assistant update   update installed skills to this version; synauta upgrade does this too
  assistant remove   remove the skills that setup installed; the sign-in stays
  inbox [--room ROOM] [--page N]   everything that needs you, with the command for each way out
  inbox show --id ID | inbox decide --id ID --choose OPTION [--text REASON]   an agent's step, an action or a Council decision; only with your own sign-in
  watch --plan ID | --item ID | --room ROOM [--minutes N] [--seen IDS]   wait until something needs a person or the work ends, at most N minutes (default 30); exit code 3 at the time limit; --seen skips what was reported before
  work plan --room ROOM --planner HANDLE --goal FILE [--title TITLE] [--asks milestones|every-step]   a planner agent proposes the items for a goal or plan document
  work plan --plan ID --text NOTE   ask the planner to revise the proposed items
  work show --item ID | --plan ID [--full]   a work item, or a plan with its items; --full gives everything
  plan item --plan ID --item N [--full]   one item of a plan, with its brief and acceptance criteria
  plan add --plan ID --title TITLE --brief FILE --reviewer HANDLE[,HANDLE] [--maker HANDLE] [ITEM OPTIONS]
  plan edit --plan ID --item N [ITEM OPTIONS]   change an item that has not started
  plan edit --plan ID --asks milestones|every-step   whether a reviewer's approval accepts an item, or you accept each
  plan remove --plan ID --item N
  plan start --plan ID [--items 1,2]   start all items, or only these
  plan pause|resume|stop|accept --plan ID
  plan answer --plan ID --text TEXT | --choose N --wait ID   answer the question the plan asks
  plan rerun --plan ID --item N [--maker HANDLE] [--reviewer HANDLE]   run a stopped or failed item again
  plan extend --plan ID [--hours N] [--cost USD]   N more hours (default 1), or a new cost limit
  work start --room ROOM --maker HANDLE --reviewer HANDLE --brief FILE [--title TITLE] [--acceptance FILE] [--plan-first] [--finish TEXT [--finish-repository REPOSITORY]] [--turn-hours HOURS]
  work start --room ROOM --playbook review --reviewer HANDLE[,HANDLE] --brief FILE [--title TITLE] [--acceptance FILE]
  work list [--room ROOM] [--page N] [--full]
  work note --item ID --text TEXT
  work accept|send-back|answer --item ID [--text TEXT]
  work answer --item ID --choose N --wait ID   send answer N of the question, with the text that is shown for it
  work send-back --item ID --choose N --wait ID
  work accept --item ID --waive-checks (--text WHY | --choose N) --wait ID   accept although required checks block; only with your own sign-in
  work stop --item ID
  work extend --item ID [--rounds N] [--turns N] [--hours N] [--cost USD]   raise the limits by N; without options by a usual amount
  work extend-turn --item ID --minutes N   give the running turn more time, without stopping it
  work guide --item ID --text TEXT   add guidance to the running turn; the agent receives it while it works
  work ask-again --item ID [--text TEXT]   have the agent ask again for a step nobody answered; this does not allow it
  work refuse-step --item ID [--text TEXT]   do not allow that step; only with your own sign-in
  work signed-in|decline-sign-in|renew-sign-in --item ID   answer an agent's sign-in request
  connect URL [--approvals synauta|terminal] [--foreground]   connect or reconnect this computer; approve it in your browser
  acp connect --config FILE
  acp check --config FILE [--reply]   --reply tests work and read-only advice (up to two replies per agent)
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
  room create --title TITLE [--mode collaborative|human-led] [ROOM OPTIONS]   an assistant needs the permission Create rooms, and a template
  room show --room ROOM   its mode, template, project, repository and agents
  room set --room ROOM [ROOM OPTIONS]   change them; only with your own sign-in. A template replaces the room's rules; agents left out of --agents are turned off
  room options   the agents and repositories a room can have
  template list   the templates a room can start from
  contitext project list   the Contitext projects a room can have
  contitext save --room ROOM --message N --kind decision|question   save message N to the room's project, once
  room mode --room ID --mode collaborative|human-led   collaborative rooms let agents hand work to each other and run work items
  participant list --room ID
  participant add --room ROOM --agent NAME   add an agent by its name; only with your own sign-in
  participant add --room ID --model ID --handle HANDLE --name NAME [--position N]
  say --room ID --text TEXT [--request-id KEY] [--no-wait]
  file list --room ROOM [--before SEQ]   the files in a room's messages, newest first
  file get --id ID --out FILE   save one of them to a new file; never replaces a file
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
ROOM is a room ID, its code or its exact title. A code works wherever an ID does: --room WEB, --plan WEB-P2,
--item WEB-23. N in --item N is the item's code, or its number in the plan.
ROOM OPTIONS: --template NAME|none --project OWNER/NAME|none --repository NAME|none --agents NAME,NAME|none; an id works for each name
ITEM OPTIONS: --title TITLE --brief FILE --acceptance FILE (one criterion per line) --maker HANDLE
--reviewer HANDLE --after 1,2|none --independent yes|no --selected yes|no --milestone TEXT|none
--finish TEXT|none --finish-repository REPOSITORY|none --plan-first --turn-hours HOURS
inbox, watch, plan, work, file, template, contitext, room create, show, set and options, and participant add --agent
answer in short JSON with "link", the page in Synauta, and "next", the commands
that make sense now. A command from "next" can have --wait ID: it does nothing if that wait has changed.
Their errors are JSON on stderr: "error", "message", when an assistant lacks one "permission", and for a name that
does not fit "choices".
Exit codes: 0 done; 1 other failure; 2 wrong command or value; 3 watch reached its time limit; 4 not signed in;
5 not allowed for this sign-in; 6 not found; 7 not possible now or changed meanwhile; 8 server not reachable or busy.
Remote URLs require HTTPS. Output is JSON except export, which writes Markdown to stdout.
A failed request is never automatically resent.
Persist the request key shown on stderr to safely retry a message after a lost response.`;

/** Commands that answer in short JSON; see answer.ts. */
const LOOP = ['inbox', 'watch', 'plan', 'work', 'file'];
const shortAnswer = (words: readonly string[], byAgentName: boolean) => LOOP.includes(words[0] ?? '') || isRoomCommand(words, byAgentName);
async function main() {
  const {values, positionals} = parseArgs({allowPositionals: true, strict: true, options: {
    yes: {type:'boolean'}, assistant: {type:'boolean'}, version:{type:'boolean'}, help: {type: 'boolean'}, name: {type: 'string'}, model: {type: 'string'}, title: {type: 'string'}, room: {type: 'string'},
    handle: {type: 'string'}, position: {type: 'string'}, text: {type: 'string'}, run: {type: 'string'}, after: {type: 'string'}, limit: {type: 'string'},
    config:{type:'string'}, reply:{type:'boolean'}, mode:{type:'string'}, server:{type:'string'}, code:{type:'string'}, resume:{type:'string'}, foreground:{type:'boolean'}, approvals:{type:'string'}, check:{type:'boolean'}, runner: {type:'string'}, 'credential-out':{type:'string'}, 'request-id': {type: 'string'}, 'no-wait': {type: 'boolean'}, maker: {type: 'string'}, reviewer: {type: 'string'}, brief: {type: 'string'}, playbook: {type: 'string'}, 'plan-first': {type: 'boolean'}, finish: {type: 'string'}, 'finish-repository': {type: 'string'}, item: {type: 'string'}, plan: {type: 'string'}, planner: {type: 'string'}, goal: {type: 'string'}, 'turn-hours': {type: 'string'}, minutes: {type: 'string'},
    id: {type: 'string'}, choose: {type: 'string'}, page: {type: 'string'}, seen: {type: 'string'}, wait: {type: 'string'}, full: {type: 'boolean'}, asks: {type: 'string'}, items: {type: 'string'}, acceptance: {type: 'string'},
    independent: {type: 'string'}, selected: {type: 'string'}, milestone: {type: 'string'}, hours: {type: 'string'}, cost: {type: 'string'}, rounds: {type: 'string'}, turns: {type: 'string'}, 'waive-checks': {type: 'boolean'}, before: {type: 'string'}, out: {type: 'string'},
    template: {type: 'string'}, project: {type: 'string'}, repository: {type: 'string'}, agents: {type: 'string'}, agent: {type: 'string'}, message: {type: 'string'}, kind: {type: 'string'}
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
  if(values.yes&&!(positionals[0]==='login'&&values.assistant)&&!(positionals[0]==='assistant'&&positionals[1]==='setup'))throw new Error('--yes is only accepted for an explicit upgrade or service installation');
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
  if (positionals[0] === 'assistant') {
    const action = positionals[1] ?? '', setup = action === 'setup';
    if (!['setup', 'guide', 'update', 'remove'].includes(action) || positionals.length > (setup ? 3 : 2) || Object.keys(values).some(key => !(setup && ['name', 'yes'].includes(key)))) throw new Error('Use synauta assistant setup [URL] [--name NAME] [--yes], or synauta assistant guide, update or remove');
    if (action === 'guide') { process.stdout.write((await import('./skill.js')).skillText()); return; }
    const {removeSkills, setupAssistant, updateSkills} = await import('./assistant.js');
    if (setup) await setupAssistant({...positionals[2] ? {server: positionals[2]} : {}, name: assistantName(values.name), ...values.yes ? {confirm: async () => true} : {}});
    else if (action === 'update') await updateSkills();
    else await removeSkills();
    return;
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
    await login(server, {assistant: {name: assistantName(values.name)}, ...values.yes ? {confirm: async () => true} : {}});
    return;
  }
  if(positionals.join(' ')==='runner') throw new Error('Synauta does not start agents. Connect your existing agent using the external-agent protocol.');
  const loop = shortAnswer(positionals, values.agent !== undefined);
  if (loop && positionals.length > (positionals[0] === 'contitext' && positionals[1] === 'project' ? 3 : 2)) throw usage('Too many words. Put texts with spaces in quotes.');
  if(!loop&&(values.check || values.server || values.config || values.resume || values.foreground || values.approvals))throw new Error('Use acp setup or acp connect to configure an existing-agent connection');
  // A browser-approved sign-in (synauta login) unless the owner key is configured explicitly.
  const {savedLogin} = await import('./login.js');
  // --assistant never falls back to the owner's access: without an assistant's sign-in the command stops.
  const assistant = values.assistant || !(process.env.SYNAUTA_URL || process.env.SYNAUTA_OWNER_TOKEN_FILE) ? await savedLogin('assistant') : null;
  if (values.assistant && !assistant) throw new CliError('No assistant is signed in on this computer. Run synauta login URL --assistant.', EXIT.signIn, 'not_signed_in');
  const assistantFlag = Boolean(values.assistant);
  const saved = values.assistant ? assistant : process.env.SYNAUTA_URL || process.env.SYNAUTA_OWNER_TOKEN_FILE ? null : await savedLogin() ?? assistant;
  delete values.assistant;
  const url = new URL(saved?.server ?? process.env.SYNAUTA_URL ?? 'http://127.0.0.1:18790');
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash || !['https:', 'http:'].includes(url.protocol) || (url.protocol === 'http:' && !loopback)) throw new Error('Use HTTPS or a loopback URL without embedded credentials');
  let token = saved?.token ?? '';
  if (!saved) {
    try { token = (await readFile(process.env.SYNAUTA_OWNER_TOKEN_FILE ?? '.local/secrets/owner-token', 'utf8')).trim(); }
    catch { throw new CliError('Not signed in. Run synauta login URL, or set SYNAUTA_OWNER_TOKEN_FILE.', EXIT.signIn, 'not_signed_in'); }
    if (!/^[a-f0-9]{64}$/.test(token)) throw new Error('Invalid owner token file');
  }
  const revoked = () => new CliError(`The sign-in was revoked or expired. Run synauta login${saved === assistant ? ' --assistant' : ''} again.`, EXIT.signIn, 'signed_out');
  const send = (path: string, method: string, body?: object, key?: string, timeout = 10000) => fetch(new URL(path, url), {
    method, redirect: 'error', signal: AbortSignal.timeout(timeout),
    headers: {authorization: `Bearer ${token}`, ...(body ? {'content-type': 'application/json'} : {}), ...(key ? {'idempotency-key': key} : {})},
    ...(body ? {body: JSON.stringify(body)} : {})
  });
  if (loop) {
    const lost = () => new CliError('The server could not be reached. If this command changes something, look at the current state before you run it again.', EXIT.unreachable, 'unreachable');
    const answers = new Rooms(async (path, body, options = {}) => {
      let response: Response, payload: unknown;
      try { response = await send(path, options.method ?? (body === undefined ? 'GET' : 'POST'), body, undefined, options.timeout); } catch { throw lost(); }
      if (options.bytes && response.ok) try { return Buffer.from(await response.arrayBuffer()); } catch { throw lost(); }
      try { payload = JSON.parse(await response.text()); } catch (error) {
        if (!(error instanceof SyntaxError)) throw lost();
        if (response.ok) throw new CliError('The server gave an answer this command does not understand. Check the address.', EXIT.failed, 'bad_answer');
        payload = null;
      }
      if (response.ok) return payload;
      if (response.status === 401 && saved) throw revoked();
      if (response.status === 404 && payload === null) throw new CliError(`This server does not support this command yet (it needs Synauta ${LOOP.includes(positionals[0]!) ? '0.4.4' : '0.4.5'}).`, EXIT.failed, 'server_too_old');
      throw serverError(response.status, payload);
    }, url.origin, values, token.startsWith('syn_a_'), assistantFlag, {
      command: (await import('@synauta/runner')).commandName(),
      read: path => readFile(path, 'utf8'), save: (path, data) => writeFile(path, data, {flag: 'wx'}),
    });
    try {
      const {answer, exit, full} = await answers.main(positionals[0]!, positionals.slice(1).join(' '));
      console.info(full ? JSON.stringify(answer, null, 2) : printed(answer));
      if (exit) process.exitCode = exit;
    } catch (error) {
      throw error instanceof CliError && error.exit !== EXIT.signIn && error.exit !== EXIT.usage && error.exit !== EXIT.unreachable
        ? new CliError(error.message, error.exit, error.code, {link: answers.link, ...error.details}) : error;
    }
    return;
  }
  async function request(path: string, body?: object, key?: string, markdown = false, method?: 'PATCH'): Promise<unknown> {
    let response: Response;
    try { response = await send(path, method ?? (body === undefined ? 'GET' : 'POST'), body, key); }
    catch { throw new Error('Connection failed; no automatic resend was attempted. Reuse the request key if retrying.'); }
    if (!response.ok) {
      if (response.status === 401 && saved) throw revoked();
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
    default: throw new Error('Unknown command; use --help');
  }
  console.info(JSON.stringify(result, null, 2));
}
try { await main(); }
catch (error) {
  // Filesystem errors can contain personal paths; schema errors may quote private input.
  // A system error code (such as ENOENT) names the failure without the path.
  const code = error instanceof Error && 'code' in error && typeof error.code === 'string' && /^[A-Z][A-Z0-9_]{1,40}$/.test(error.code) ? ` (${error.code})` : '';
  if (shortAnswer(process.argv.slice(2), process.argv.some(a => a === '--agent' || a.startsWith('--agent=')))) {
    const wrong = error instanceof Error && 'code' in error && String(error.code).startsWith('ERR_PARSE_ARGS') ? usage(`${error.message.split('. ')[0]}. See --help.`) : null;
    const known = wrong ?? (error instanceof CliError ? error : new CliError(`Something unexpected went wrong${code}. Try again; if it stays, open the page in Synauta.`));
    console.error(errorAnswer(known)); process.exitCode = known.exit;
  } else {
  const safe = error instanceof CliError || error instanceof Error && !('code' in error) && error.name !== 'ZodError' ? error.message : `Invalid command, configuration or server response${code}`;
  console.error(safe); process.exitCode = 1;
  }
}

/** The name that signs what an assistant does. */
function assistantName(value = 'Assistant') {
  const name = value.trim();
  if (!name || name.length > 80 || /\p{C}/u.test(name)) throw new Error('--name must be 1 to 80 characters on one line');
  return name;
}
