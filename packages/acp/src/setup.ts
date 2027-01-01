// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import {STEP_SUPPORT} from './own-tools.js';
import { describeBrowser, detectBrowser, type FoundBrowser } from './browser.js';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, lstat, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { createInterface } from 'node:readline/promises';
import { z } from 'zod';
import { WORK_LIMIT_DEFAULTS, PairingPolled, DeviceRequestCreate, DeviceRequestCreated, type PairingAgentInput, type ReplyResult } from '@synauta/contracts';
import { userPaths, computerName, commandName, failureText } from '@synauta/runner';
import { agentEnvironment, privateValues, stateEnvironment } from './environment.js';
import { ApprovalMode, agentConfigSchema, loadAcpConfig, type AcpConfig, type AgentConfig } from './config.js';
import { AcpExecutor, hermesTimeout, UNCONFIRMED } from './adapter.js';
import { terminalPermission } from './permissions.js';

// A `synauta connect` request, approved in a signed-in browser. Only the credential's hash leaves this computer.
const pendingSchema = z.strictObject({server: z.string(), claim: DeviceRequestCreate, agents: z.array(agentConfigSchema).min(1).max(16), approvals: ApprovalMode.optional(), pairingId: z.uuid().optional(),
  // The earlier connection on this computer that a reconnect writes its new credential into.
  replaces: z.string().optional()});
type Pending = z.infer<typeof pendingSchema>;
export const quoteArgument = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
export function setupOrigin(value: string) {
  const url = new URL(value);
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/' || (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname)))) throw new Error('Use an HTTPS server origin or a loopback HTTP origin.');
  return url.origin;
}
async function executable(path: string) { try { await access(path, constants.X_OK); return (await lstat(path)).isDirectory() ? null : path; } catch { return null; } }
export async function findExecutable(name: string, searchPath = process.env.PATH ?? '') {
  if (isAbsolute(name)) return executable(name);
  for (const directory of searchPath.split(delimiter).filter(Boolean)) {
    const found = await executable(resolve(directory, name)); if (found) return found;
  }
  return null;
}
async function privateDirectory(path: string) {
  await mkdir(path, {recursive:true,mode:0o700});
  const stat = await lstat(path);
  // An existing container directory can be listable; each new connection below
  // it is private. Never accept a shared writable or foreign-owned container.
  if (!stat.isDirectory() || stat.mode & 0o022 || process.getuid && stat.uid !== process.getuid()) throw new Error('Connection directory must be owned by you, not shared writable, and not a symbolic link.');
}
async function readPrivate(path: string) {
  const stat = await lstat(path);
  if (!stat.isFile() || stat.mode & 0o077) throw new Error('Connection files must be private regular files.');
  return readFile(path, 'utf8');
}
async function savePrivate(path: string, value: string) {
  try { await readPrivate(path); } catch (error) { if (!(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')) throw error; }
  const temporary = path + '.' + randomUUID();
  await writeFile(temporary, value, {flag:'wx',mode:0o600}); await rename(temporary, path);
}
type SelectedAgent = {name: string; kind: PairingAgentInput['kind']; config: AgentConfig};
type Ask = (question: string, fallback?: string) => Promise<string>;

const LABEL = {codex:'Codex',claude:'Claude Code',hermes:'Hermes',grok:'Grok Build',custom:'Custom ACP program'} as const;
/** What to do on this computer when setup does not find Grok Build. */
const GROK_MISSING = 'Grok Build was not found. To add it, install it (https://docs.x.ai/build/overview), sign in with: grok login, then run setup again in a new terminal.';
/** A short lowercase label for this computer, used to name its agents. */
export function machineSlug(name: string) {
  return name.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,60) || 'computer';
}
export type DetectedAgent = {kind: Exclude<PairingAgentInput['kind'],'custom'>; label: string; config: Omit<AgentConfig,'instanceId'> | null; missing: string | null; install?: string};
/** npm packages providing the ACP adapters setup looks for. */
export const ADAPTER_PACKAGES = {claude: '@agentclientprotocol/claude-agent-acp', codex: '@agentclientprotocol/codex-acp'} as const;
async function adapter(name: string, find: typeof findExecutable) {
  return await find(name) ?? await find(join(userPaths().data,'acp-adapters/node_modules/.bin',name)) ?? await find(join(homedir(),'.local/share/synauta/acp-adapters/node_modules/.bin',name));
}
// Only inspect directory entries and marker names. Never read profile contents.
async function hermesAgents(command: string, cwd: string, home: string): Promise<DetectedAgent[]> {
  const root = basename(dirname(home)) === 'profiles' ? dirname(dirname(home)) : home;
  const profiles = join(root, 'profiles');
  const names: string[] = [];
  const markers = ['config.yaml', '.env', 'SOUL.md', 'profile.yaml', 'auth.json', 'state.db'];
  for (const name of (await readdir(profiles).catch(() => [])).sort()) {
    if (name === 'default' || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(name)) continue;
    if (await lstat(join(profiles, '.deleted', name)).catch(() => null)) continue;
    const entries = await readdir(join(profiles, name), {withFileTypes:true}).catch(() => []);
    if (entries.some(entry => markers.includes(entry.name) && (entry.isFile() || entry.isSymbolicLink()))) names.push(name);
  }
  if (!names.length) return [{kind:'hermes', label:LABEL.hermes, config:{command,args:['acp'],cwd,env:{HERMES_HOME:home}}, missing:null}];
  return ['default', ...names].map(name => ({
    kind:'hermes', label:`Hermes (profile ${name})`, missing:null,
    config:{command, args:['--profile', name, 'acp'], cwd, env:{HERMES_HOME:root}},
  }));
}
// Detection is local. Finding a program does not run it or inspect its account.
export async function detectAgents(cwd: string, find = findExecutable, hermesHome = process.env.HERMES_HOME || join(homedir(), '.hermes')): Promise<DetectedAgent[]> {
  const found: DetectedAgent[] = [];
  for (const kind of ['claude','codex'] as const) {
    const binary = await find(process.env[kind === 'codex' ? 'CODEX_PATH' : 'CLAUDE_CODE_EXECUTABLE'] ?? kind);
    if (!binary) continue;
    const name = kind === 'codex' ? 'codex-acp' : 'claude-agent-acp';
    const command = await adapter(name, find);
    found.push({kind, label: LABEL[kind], config: command ? {command, args: [], cwd, harness: {kind, executable: binary}} : null, missing: command ? null : `its ACP adapter ${name} is not installed`, ...(command ? {} : {install: ADAPTER_PACKAGES[kind]})});
  }
  const hermes = await find('hermes');
  if (hermes) found.push(...await hermesAgents(hermes, cwd, resolve(hermesHome)));
  // Grok Build speaks ACP itself: no adapter. Its own settings decide models and permissions.
  const grok = await find('grok');
  if (grok) found.push({kind:'grok', label:LABEL.grok, config:{command:grok,args:['agent','stdio'],cwd}, missing:null});
  return found;
}
/** A Hermes profile names its agent (studio-hermes-qa); the default profile keeps studio-hermes. */
function agentBase({kind, config}: Pick<DetectedAgent, 'kind' | 'config'>) {
  const profile = kind === 'hermes' && config?.args[0] === '--profile' ? config.args[1] : undefined;
  return profile && profile !== 'default' ? `${kind}-${profile}` : kind;
}
/** Default names: machine-agent, with a number when the name is taken. */
export function agentName(machine: string, base: string, taken: string[]) {
  const name = machineSlug(machine)+'-'+base.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,36).replace(/-+$/,'');
  let candidate = name; for (let n = 2; taken.includes(candidate); n++) candidate = name+'-'+n;
  return candidate;
}
async function customAgent(ask: Ask, machine: string, cwd: string, taken: string[], find: typeof findExecutable): Promise<SelectedAgent> {
  const commandInput = await ask('ACP program (absolute path)');
  const command = isAbsolute(commandInput) ? await find(commandInput) : null;
  if (!command) throw new Error('Select an installed ACP program by its absolute path.');
  const args = z.array(z.string().max(4096)).max(64).parse(JSON.parse(await ask('Arguments as a JSON array','[]')));
  const directory = resolve(await ask('Working folder',cwd));
  if (!(await lstat(directory)).isDirectory() || args.some(a => a.includes('\0'))) throw new Error('Invalid local agent configuration.');
  const name = z.string().trim().min(1).max(100).regex(/^[^\p{Cc}]+$/u).parse(await ask('Name',agentName(machine,basename(command),taken)));
  return {name,kind:'custom',config:{instanceId:randomUUID(),command,args,cwd:directory}};
}
/**
 * The folder the agents start in. Asked every time; the current folder is the
 * default unless it is the home directory, which is never chosen by default.
 * A folder holding several projects is fine: agents can work in any of them,
 * within their own permissions (some limit writing to this folder).
 */
export async function chooseWorkingFolder(ask: Ask, cwd: string, home = homedir()) {
  const suggested = resolve(cwd) === resolve(home) ? '' : cwd;
  for (let attempt = 0; attempt < 3; attempt++) {
    const answer = (await ask(suggested ? 'Working folder for these agents' : 'Working folder for these agents (a project, or a folder with your projects such as ~/dev; not your home folder)', suggested)).trim();
    if (!answer) { console.info('Enter a folder, for example ~/dev or ~/projects/my-project. Agents start there and can work in projects inside it.'); continue; }
    const directory = resolve(answer.startsWith('~/') ? join(home, answer.slice(2)) : answer);
    try { if ((await lstat(directory)).isDirectory()) return directory; } catch { /* reported below */ }
    console.info(`${directory} is not an existing folder.`);
  }
  throw new Error('Choose an existing working folder, then run setup again.');
}
async function chooseMemory(ask: Ask, agent: SelectedAgent) {
  const {name, kind, config} = agent;
  if (kind === 'hermes') return;
  const choice = (await ask(`${name}: shared (use existing memory and sign-in) or own (another agent with its own memory)?`, 'shared')).toLowerCase();
  if (choice === 'shared') {
    // A folder chosen in this terminal is unknown to the background service, which would
    // use the default folder and its account. Keep the choice; only the path is saved.
    if (kind === 'grok' && process.env.GROK_HOME) {
      const folder = resolve(process.env.GROK_HOME);
      config.env = agentEnvironment.parse({GROK_HOME:folder});
      console.info(`  ${name} uses the Grok folder set in this terminal, also in the background: GROK_HOME=${quoteArgument(folder)}`);
    }
    return;
  }
  if (choice !== 'own') throw new Error('Choose shared or own.');
  const variable = kind === 'codex' ? 'CODEX_HOME' : kind === 'claude' ? 'CLAUDE_CONFIG_DIR' : kind === 'grok' ? 'GROK_HOME'
    : await ask('State folder environment variable supported by this program (name only)');
  const parent = join(userPaths().data, 'agent-state');
  const folder = join(parent, config.instanceId);
  config.env = agentEnvironment.parse({[variable]:folder});
  config.setup = {name,kind,memory:'own',stateVariable:variable};
  await privateDirectory(parent);
  await mkdir(folder, {mode:0o700});
  const assignment = `${variable}=${quoteArgument(folder)}`;
  const command = config.harness ? `${assignment} ${quoteArgument(config.harness.executable)}${kind === 'codex' ? ' login' : '\n    Then type /login.'}`
    : kind === 'grok' ? `${assignment} ${quoteArgument(config.command)} login`
    : `export ${assignment}\n    Then run the program’s sign-in command in that terminal.`;
  console.info(`Sign in once for ${name} in a separate terminal before continuing. Never enter credentials here.\n    ${command}`);
  if (kind === 'grok') console.info('  Its sign-in, settings, conversations and memory stay in that folder. Grok still reads your ~/.claude and ~/.cursor settings; docs/agent-setup.md says how to turn most of that off.');
}

function describeAgent({name,kind,config}: SelectedAgent) {
  const variable = config.setup?.stateVariable;
  const memory = kind === 'hermes' ? `profile ${config.args[0] === '--profile' ? config.args[1] : 'current'}`
    : variable ? `own memory (${variable})` : 'shared memory and sign-in';
  console.info(`  ${name}  ${LABEL[kind]} · ${memory} · ${config.command} · working in ${config.cwd}`);
}

export async function chooseAgents(ask: Ask, machine: string, cwd: string, detected: DetectedAgent[], find = findExecutable, browser: typeof detectBrowser = detectBrowser, existingNames: string[] = []): Promise<SelectedAgent[]> {
  const ready = detected.filter(agent => agent.config);
  console.info('Agents on this computer:');
  // With each agent, whether its own harness has a browser tool (P4).
  for (const [index, agent] of ready.entries()) {
    const found = await browser(agent.kind === 'claude' || agent.kind === 'codex' ? agent.kind : undefined, agent.config!.cwd).catch(() => undefined);
    console.info(`  ${index+1}. ${agent.label} · ${describeBrowser(found)}`);
  }
  console.info(`  ${ready.length+1}. Custom ACP program`);
  const missing = detected.filter(agent => !agent.config);
  for (const agent of missing) console.info(`  (${agent.label} was found, but ${agent.missing}.)`);
  if (!detected.some(agent => agent.kind === 'grok')) console.info(`  (${GROK_MISSING})`);
  const packages = missing.flatMap(agent => agent.install ? [agent.install] : []);
  if (packages.length) console.info(`  To include ${packages.length === 1 ? 'it' : 'them'}, run this, then run setup again (it uses the agent's existing sign-in):\n    npm install -g ${packages.join(' ')}`);
  // Explicit selection prevents accidentally connecting every private profile.
  const hasProfiles = ready.some(a => a.kind === 'hermes' && a.config?.args[0] === '--profile');
  const fallback = hasProfiles ? '' : ready.map((_, index) => index+1).join(',') || '1';
  const answer = await ask('Connect which? Numbers separated by commas (repeat a number for another agent)',fallback);
  const picks = answer.split(/[\s,]+/).filter(Boolean).map(Number);
  if (picks.length > 16) throw new Error('Choose up to 16 agents at once.');
  if (!picks.length || picks.some(n => !Number.isInteger(n) || n < 1 || n > ready.length+1)) throw new Error(`Choose numbers from 1 to ${ready.length+1}.`);
  const selected: SelectedAgent[] = [];
  const taken = () => [...existingNames, ...selected.map(agent => agent.name)];
  for (const pick of picks) {
    const agent = ready[pick-1];
    if (agent) {
      selected.push({name:agentName(machine,agentBase(agent),taken()),kind:agent.kind,config:{...agent.config!,instanceId:randomUUID()}});
    } else selected.push(await customAgent(ask,machine,cwd,taken(),find));
  }
  while (picks.includes(ready.length+1) && selected.length < 16 && (await ask('Add another custom program? yes/no','no')).toLowerCase() === 'yes') {
    selected.push(await customAgent(ask,machine,cwd,taken(),find));
  }
  for (const agent of selected) {
    agent.config.setup = {name:agent.name,kind:agent.kind,memory:agent.kind === 'hermes' ? 'profile' : 'shared'};
    await chooseMemory(ask, agent);
  }
  if (selected.some(agent => agent.config.setup?.memory === 'own')) await ask('Press Enter when sign-in is complete');
  return selected;
}

/**
 * `previous`: this computer's earlier connection to the server. One of its agents
 * is sent as a hint so the owner can approve this as reconnecting it; if the
 * owner does, the new credential is written into that connection's directory.
 */
export async function startSetup(server: string, deviceName: string, agents: SelectedAgent[], root: string, approvals: 'synauta' | 'terminal' = 'synauta', previous: {agent: string; directory: string} | null = null) {
  if (agents.length > 16) throw new Error('Connect up to 16 agents at once.');
  const origin = setupOrigin(server);
  const token = randomBytes(32).toString('hex');
  const claim = DeviceRequestCreate.parse({deviceName, credentialHash:createHash('sha256').update(token).digest('hex'), agents:agents.map(a => ({localId:a.config.instanceId,name:a.name,kind:a.kind})), previousAgent:previous?.agent ?? null});
  await privateDirectory(root);
  const directory = join(root, randomUUID()); await mkdir(directory, {mode:0o700});
  // Persist the locally generated credential before any network side effect.
  await writeFile(join(directory,'credential'), token+'\n', {flag:'wx',mode:0o600});
  const pending = pendingSchema.parse({server:origin, claim, agents:agents.map(a => a.config), approvals, ...previous ? {replaces:previous.directory} : {}});
  await savePrivate(join(directory,'setup.json'),JSON.stringify(pending,null,2)+'\n');
  return directory;
}
/** A server from before Grok Build had its own kind refuses the whole request as invalid: say so. */
async function requestAgents(server: string, path: string, body: {agents: {kind: string}[]}, token: string | undefined, fetcher: typeof fetch) {
  try { return await request(server, path, body, token, fetcher); }
  catch (error) {
    if (error instanceof Error && error.message === 'Pairing invalid_request (HTTP 400).' && body.agents.some(agent => agent.kind === 'grok')) throw new Error('This Synauta server is older than this connector and does not know Grok Build. Nothing was connected. Update the server, then run setup again; or run setup again now without Grok Build.', {cause: error});
    throw error;
  }
}
async function request(server: string, path: string, body: object, token?: string, fetcher: typeof fetch = fetch): Promise<unknown> {
  let response: Response;
  try { response = await fetcher(new URL(path,server), {method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),headers:{'content-type':'application/json',...(token ? {authorization:'Bearer '+token} : {})},body:JSON.stringify(body)}); }
  catch { throw new Error('Connection failed. Resume this setup to retry safely.'); }
  if (!response.ok) {
    const payload = await response.json().catch(() => ({})) as {error?: unknown};
    const code = typeof payload.error === 'string' && /^[a-z_]+$/.test(payload.error) ? payload.error : 'request_failed';
    throw new Error(`Pairing ${code} (HTTP ${response.status}).`);
  }
  return response.json();
}
export async function loadSetup(directory: string): Promise<{pending: Pending; token: string}> {
  const stat = await lstat(directory); if (!stat.isDirectory() || stat.mode & 0o077) throw new Error('Setup directory must be private.');
  const pending = pendingSchema.parse(JSON.parse(await readPrivate(join(directory,'setup.json')))); setupOrigin(pending.server);
  const token = (await readPrivate(join(directory,'credential'))).trim();
  if (!/^[a-f0-9]{64}$/.test(token) || createHash('sha256').update(token).digest('hex') !== pending.claim.credentialHash || pending.agents.length !== pending.claim.agents.length || pending.agents.some(a => !pending.claim.agents.some(p => p.localId === a.instanceId))) throw new Error('Invalid saved pairing configuration.');
  return {pending,token};
}
export async function claimSetup(directory: string, fetcher: typeof fetch = fetch) {
  const {pending} = await loadSetup(directory);
  const fingerprint = pending.claim.credentialHash.slice(0,16).toUpperCase().match(/.{4}/g)!.join('-');
  if (!pending.pairingId) {
    const result = DeviceRequestCreated.parse(await requestAgents(pending.server,'/v1/device-requests',pending.claim,undefined,fetcher));
    if (result.fingerprint !== fingerprint) throw new Error('Pairing fingerprint mismatch.');
    pending.pairingId = result.id;
    await savePrivate(join(directory,'setup.json'),JSON.stringify(pending,null,2)+'\n');
  }
  return {id:pending.pairingId, fingerprint, url:pending.server+'/#device='+pending.pairingId};
}
export async function pollSetup(directory: string, fetcher: typeof fetch = fetch) {
  const {pending, token} = await loadSetup(directory);
  if (!pending.pairingId) throw new Error('Claim this setup first.');
  const result = PairingPolled.parse(await request(pending.server,'/v1/device-requests/poll',{id:pending.pairingId},token,fetcher));
  if (result.status !== 'approved') return {status:result.status, file:null};
  const registrations = result.registrations;
  if (registrations.length !== pending.agents.length || new Set(registrations.map(r => r.id)).size !== registrations.length || new Set(registrations.map(r => r.localId)).size !== registrations.length || pending.claim.agents.some(a => !registrations.some(r => r.localId === a.localId && r.name === a.name && r.kind === a.kind))) throw new Error('Unexpected pairing registration.');
  await savePrivate(join(directory,'connection.json'),JSON.stringify({server:pending.server,credentialFile:'credential',stateDirectory:'state',instances:registrations.map(r => ({id:r.id}))},null,2)+'\n');
  const agents = pending.agents.map(a => ({...a,instanceId:registrations.find(r => r.localId === a.instanceId)!.id}));
  const file = join(directory,'acp.json');
  // A setup saved before this choice existed keeps the earlier, terminal-only behaviour.
  const acp = JSON.stringify({connectionFile:'connection.json',...pending.approvals ? {approvals:pending.approvals} : {},agents},null,2)+'\n';
  await savePrivate(file,acp);
  if (loadAcpConfig(file).unavailable?.length) throw new Error('A selected working directory is missing. Choose an existing folder and resume setup.');
  const previous = await reconnected(directory,pending.replaces,registrations.map(r => r.id));
  if (!previous) return {status:result.status,file};
  // The owner approved this as reconnecting the earlier connection on this computer:
  // it takes the new credential and this setup's recovery record, so its saved
  // commands and service keep working and `--resume` works on either directory.
  // This setup keeps only its recovery record, so it is not listed as a second
  // connection; `retireSetups` removes it once the connection has started.
  await savePrivate(join(previous,'credential'),token+'\n');
  await savePrivate(join(previous,'connection.json'),await readPrivate(join(directory,'connection.json')));
  await savePrivate(join(previous,'acp.json'),acp);
  await savePrivate(join(previous,'setup.json'),JSON.stringify({...pending,replaces:undefined},null,2)+'\n');
  loadAcpConfig(join(previous,'acp.json'));
  await rm(file,{force:true}); await rm(join(directory,'connection.json'),{force:true});
  return {status:result.status,file:join(previous,'acp.json')};
}
/**
 * Removes the temporary setup whose approval was written into this connection:
 * the one with the same request and credential as the connection's recovery
 * record. Call it once the connection has started; until then it stays
 * resumable. Any other setup, waiting or approved, is left untouched.
 */
export async function retireSetups(file: string) {
  const target = resolve(dirname(file)), root = dirname(target);
  let record: Pending;
  try { record = pendingSchema.parse(JSON.parse(await readPrivate(join(target,'setup.json')))); } catch { return; }
  if (!record.pairingId) return;
  for (const name of await readdir(root).catch(() => [] as string[])) {
    const directory = join(root, name);
    if (directory === target) continue;
    try {
      const pending = pendingSchema.parse(JSON.parse(await readPrivate(join(directory,'setup.json'))));
      if (!pending.replaces || resolve(pending.replaces) !== target || pending.pairingId !== record.pairingId || pending.claim.credentialHash !== record.claim.credentialHash) continue;
      if (await lstat(join(directory,'acp.json')).then(() => true, () => false)) continue;
      await rm(directory,{recursive:true,force:true});
    } catch { /* Not the setup of this connection's approval. */ }
  }
}
/** The earlier connection directory when the approval took over its agents, beside this setup and private. */
async function reconnected(directory: string, replaces: string | undefined, ids: string[]) {
  if (!replaces || resolve(dirname(replaces)) !== resolve(dirname(directory)) || resolve(replaces) === resolve(directory)) return null;
  try {
    const stat = await lstat(replaces); if (!stat.isDirectory() || stat.mode & 0o077) return null;
    const connection = JSON.parse(await readPrivate(join(replaces,'connection.json'))) as {instances?: {id: string}[]};
    return connection.instances?.some(i => ids.includes(i.id)) ? replaces : null;
  } catch { return null; }
}
type Confirm = (question: string) => Promise<string>;

export async function checkWaits(agents: AgentConfig[], confirm?: Confirm, print = console.error) {
  const turn = WORK_LIMIT_DEFAULTS.turnSeconds;
  const waits = new Map<string, number | null>();
  for (const agent of agents) {
    const name = agent.setup?.name ?? agent.instanceId;
    let wait = await hermesTimeout(agent);
    const comparison = wait === null ? 'unknown, cannot compare with' :
      wait + 's, ' + (wait < turn ? 'shorter than' : wait === turn ? 'equal to' : 'longer than');
    print(`${name}: permission wait ${comparison} the default work turn of ${turn}s.`);
    if (wait !== null && wait < turn) {
      if (!confirm) print('Run this check in a terminal to raise the wait. No setting changed.');
      else if ((await confirm(`Raise Hermes approvals.timeout for ${name} from ${wait}s to ${turn}s for all uses of this profile? Type yes to change it`)).trim().toLowerCase() === 'yes') {
        // Do not overwrite a different value set during the question.
        if (await hermesTimeout(agent) === wait) await hermesTimeout(agent, true);
        wait = await hermesTimeout(agent);
        print(wait === turn ? `Verified approvals.timeout at ${turn}s. Restart running agents to use it.` :
          `Could not confirm the change. Current wait: ${wait === null ? 'unknown' : wait + 's'}.`);
      }
    }
    waits.set(agent.instanceId, wait);
  }
  return waits;
}

export async function terminalWaits(config: AcpConfig) {
  if (!process.stdin.isTTY || !process.stderr.isTTY) return checkWaits(config.agents);
  const terminal = createInterface({input:process.stdin, output:process.stderr});
  const closed = new AbortController();
  terminal.on('close', () => closed.abort());
  terminal.on('SIGINT', () => terminal.close());
  try {
    return await checkWaits(config.agents, question =>
      terminal.question(question + ' [no]: ', {signal:closed.signal}).catch(() => ''));
  } finally { terminal.close(); }
}

export async function checkSetup(file: string) {
  const config = loadAcpConfig(file); const executor = new AcpExecutor(config,terminalPermission);
  const cancelled = new AbortController();
  const stop = () => {cancelled.abort();void executor.close();};
  process.once('SIGINT',stop);process.once('SIGTERM',stop);process.once('SIGHUP',stop);
  try {
    const waits = await terminalWaits(config);
    await executor.start(true, waits);
    for (const info of executor.reports()) console.info(info.stepPermissions);
    console.info('Checking each agent with one work reply and, where capacity allows, one read-only advice reply. Both can use your allowance.');
    if(cancelled.signal.aborted)throw new Error('Connection check cancelled. Use the saved reconnect command when ready.');
    const failed = await checkReplies(config, executor, cancelled.signal, {report: reportReplies(config)});
    for (const agent of config.agents) if (executor.unconfirmed.has(agent.instanceId)) console.info(`${agent.setup?.name ?? basename(agent.command)}: ${UNCONFIRMED}`);
    if (failed) console.info(`The connection is saved and the working agents are available. After fixing the above, check again with: ${commandName()} acp check --reply --config ${quoteArgument(file)}`);
  } finally { await executor.close();process.removeListener('SIGINT',stop);process.removeListener('SIGTERM',stop);process.removeListener('SIGHUP',stop); }
}
/** Asks every agent for a reply and prints the result with a fix for known problems. Returns the number that failed. */
export async function checkReplies(config: AcpConfig, executor: Pick<AcpExecutor, 'probe' | 'saveAdviceCheck'>, signal: AbortSignal, {timeoutMs = 120000, print = console.info, browser = detectBrowser, report = async () => {}}: {timeoutMs?: number; print?: (line: string) => void; browser?: typeof detectBrowser; report?: ReportReply} = {}) {
  let failed = 0;
  for (const agent of config.agents) {
    const kind = agent.harness?.kind ?? (agent.setup?.kind === 'grok' ? 'grok' : undefined);
    const program = kind ? LABEL[kind] : basename(agent.command);
    // Several agents can run one program, so name the agent too.
    const label = agent.setup?.name ? `${agent.setup.name} (${program})` : program;
    let supported = false;
    try {
      await executor.probe(agent.instanceId, AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]), ok => { supported = ok; });
      print(`  ✓ ${label} replied.`);
      await report(agent.instanceId, 'replied');
      const found = await browser(agent.harness?.kind, agent.cwd, stateEnvironment(agent)).catch(() => undefined);
      print(`    ${describeBrowser(found)[0]!.toUpperCase()}${describeBrowser(found).slice(1)}.${browserHint(found)}`);
    } catch (error) {
      failed++;
      const reason = failureText(error);
      if (!signal.aborted) await report(agent.instanceId, replyResult(reason));
      // Agent errors can echo even a truncated value. Keep only the known fix.
      print(`  ✗ ${label} did not reply: ${privateValues(agent).length ? 'Check the agent and its local settings.' : reason}`);
      const fix = agentFix(kind, agent.harness?.executable ?? agent.command, reason);
      const variable = agent.setup?.stateVariable ?? (kind === 'grok' && agent.env?.GROK_HOME ? 'GROK_HOME' : undefined);
      if (fix && variable && /sign in|login/i.test(fix)) {
        print(`    Sign in to ${agent.setup?.name ?? program} with ${variable} set to its folder from acp.json. Use the program’s own terminal login.`);
      } else if (fix) print(`    Fix: ${fix}`);
    }
    await executor.saveAdviceCheck(agent, supported);
    print(`    ${label}: ${supported ? 'read-only advice replied alongside work' : 'parallel advice unverified, advice stays queued'}.`);
  }
  return failed;
}
type ReportReply = (instanceId: string, result: z.infer<typeof ReplyResult>) => Promise<void>;
/** The kind of problem, as Synauta may show it. The agent's own text can hold private values and stays here. */
export function replyResult(reason: string): z.infer<typeof ReplyResult> {
  const text = reason.toLowerCase();
  if (/too old|update it to/.test(text)) return 'outdated';
  if (/authentication|unauthorized|not logged in|sign in|login|\b401\b|api key/.test(text)) return 'sign_in';
  if (/model/.test(text) && /not supported|not_found|not found|accessible/.test(text)) return 'model';
  if (/timed out|timeout/.test(text)) return 'timeout';
  return 'failed';
}
/** Tells Synauta how a check ended. A server without this, or out of reach, never fails the check itself. */
export function reportReplies(config: AcpConfig, fetcher: typeof fetch = fetch): ReportReply {
  return async (instanceId, result) => {
    try { await request(config.connection.server, '/v1/runners/reply-checks', {checks: [{instanceId, result}]}, (await readPrivate(config.connection.credentialFile)).trim(), fetcher); }
    catch { /* The terminal already shows the result. */ }
  };
}
/** A command or step for agent problems seen in practice, or null. */
export function agentFix(kind: 'claude' | 'codex' | 'grok' | undefined, executable: string, reason: string): string | null {
  const text = reason.toLowerCase();
  if (kind === 'claude' && /too old|update it to/.test(text)) return executable.includes('/Caskroom/') || executable.startsWith('/opt/homebrew/') || executable.startsWith('/usr/local/') ? 'brew upgrade --cask claude-code' : 'claude update';
  if (kind === 'claude' && /authentication required|sign in|not logged in|login/.test(text)) return 'sign in to Claude Code on this computer: run claude in a terminal here (not over SSH), then /login.';
  if (kind === 'codex' && /model/.test(text) && /not supported|not_found|not found|accessible/.test(text)) return "Codex's model is not available to your account: update Codex with npm install -g @openai/codex@latest, or set model in ~/.codex/config.toml.";
  if (kind === 'codex' && /authentication|unauthorized|login|401/.test(text)) return 'sign in to Codex on this computer: codex login';
  if (kind === 'grok' && /authentication|unauthorized|not signed in|grok login|\b401\b/.test(text)) return 'sign in to Grok Build on this computer: grok login';
  if (/timed out/.test(text)) return "the agent did not answer within two minutes: start it in a terminal and check it works on its own.";
  return null;
}
/** Reuse local identities and launch settings, including agents added after pairing. */
export function savedAgents(config: AcpConfig, machine: string): SelectedAgent[] {
  const saved: SelectedAgent[] = [];
  for (const agent of config.agents) {
    const kind = agent.setup?.kind ?? agent.harness?.kind ?? (basename(agent.command) === 'hermes' ? 'hermes' : 'custom');
    const name = agent.setup?.name ?? agentName(machine,kind,saved.map(a => a.name));
    saved.push({name,kind,config:agent});
  }
  return saved;
}

const WINDOWS_SETUP = 'Connecting agents works on macOS and Linux, not directly on Windows. You can try it inside WSL2 (Linux on Windows): install Node.js, Synauta and your agents there, then run this command again. See https://github.com/synauta/synauta/blob/main/docs/agent-setup.md#windows';

/** The computer asks to connect, first time or again, and the owner approves it in a signed-in browser. */
export async function setupAcp(options: {server?: string; resume?: string; approvals?: 'synauta' | 'terminal'}) {
  // First, because some Windows terminals do not count as interactive, and that message would mislead.
  if (process.platform === 'win32') throw new Error(WINDOWS_SETUP);
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('Run setup in an interactive terminal on the agent computer.');
  const terminal = createInterface({input:process.stdin,output:process.stdout});
  const cancelled = new AbortController(); let prompting=true;
  const stop = () => {cancelled.abort();terminal.close();};
  terminal.on('SIGINT',stop);terminal.on('close',()=>{if(prompting)stop();});
  process.once('SIGINT',stop);process.once('SIGTERM',stop);process.once('SIGHUP',stop);
  const fetcher:typeof fetch=(input,init)=>fetch(input,{...init,signal:AbortSignal.any([cancelled.signal,...init?.signal ? [init.signal] : []])});
  const ask = async (question: string, fallback='') => (await terminal.question(question+(fallback ? ` [${fallback}]` : '')+': ',{signal:cancelled.signal})).trim() || fallback;
  let directory = options.resume ? resolve(options.resume) : '';
  try {
    if (!directory) {
      const server = setupOrigin(options.server ?? await ask('Synauta server URL'));
      const deviceName = computerName();
      console.info(`This computer: ${deviceName} (rename it later in Synauta)`);
      const existing = (await existingConnections(join(userPaths().data,'connections'),server))[0];
      const other = await otherInstallation(server);
      if (other) console.info(`The ${other.command} command on this computer also connects to ${server} (${other.agents} ${other.agents === 1 ? 'agent' : 'agents'}). This connection is separate and appears as a second computer in Synauta: do not choose agents that connection already runs, or they appear twice. Rename one of the computers in Synauta to tell them apart.`);
      const action = existing ? (await ask(`This computer already connects to ${server} with ${existing.agents} ${existing.agents === 1 ? 'agent' : 'agents'}. Add agents, reconnect with saved agents, or start a new connection? add/reconnect/new`, 'add')).toLowerCase() : 'new';
      if (!['add','reconnect','new'].includes(action)) throw new Error('Choose add, reconnect or new.');
      const prior = existing && action !== 'new' ? loadAcpConfig(existing.file) : null;
      const saved = prior ? savedAgents(prior,deviceName) : [];
      const reconnect = () => {
        if (prior?.unavailable?.length) throw new Error('Restore missing working folders before reconnecting so all saved agents keep their places.');
        if (saved.length > 16) throw new Error('A reconnect request supports up to 16 agents.');
        return saved;
      };
      let agents: SelectedAgent[];
      if (action === 'reconnect') agents = reconnect();
      else {
        const folder = await chooseWorkingFolder(ask,process.cwd());
        agents = await chooseAgents(ask,deviceName,folder,await detectAgents(folder),findExecutable,detectBrowser,saved.map(a => a.name));
      }
      if (existing && action === 'add') {
        agents.forEach(describeAgent);
        let file: string | null = null;
        try {
          file = await extendConnection(existing.file,agents,claim => console.info(`Open this link in a browser where you are signed in to Synauta, and approve adding these agents:\n  ${claim.url}\nCheck that the page shows fingerprint ${claim.fingerprint}. Open within 24 hours. Approval lasts ten minutes from opening and can be renewed there.`),cancelled.signal,fetcher);
        } catch (error) {
          // A disconnected connection cannot ask with its old credential: ask to reconnect it instead.
          if (!(error instanceof Error && /^Pairing unauthorized /.test(error.message))) throw error;
          console.info('That connection was disconnected. Reconnect with the saved agents to keep their places in rooms.');
          const include = (await ask('Also add the newly selected agents? yes/no','no')).toLowerCase() === 'yes';
          agents = include ? [...reconnect(), ...agents] : reconnect();
        }
        if (file) {
          prompting=false;terminal.close();
          await checkSetup(file);
          return file;
        }
      }
      console.info('Connecting:');
      agents.forEach(describeAgent);
      console.info('Agents using the same program on this computer share its account and usage limits. Synauta stores only its own connection credential. Rename agents later in Synauta.');
      const approvals = options.approvals ?? prior?.approvals ?? 'synauta';
      if (approvals === 'synauta') for (const message of [...Object.values(STEP_SUPPORT), 'Synauta recognises possible sign-in data by file and folder names, not by content.']) console.info(message);
      console.info(approvals === 'synauta' ? 'Approvals: when an agent asks you to approve a step, answer in Synauta (room sidebar or Approval Inbox, also on your phone).' : 'Approvals: only in a terminal running this connection; in the background such steps are declined.');
      directory = await startSetup(server,deviceName,agents,join(userPaths().data,'connections'),approvals,prior && existing?.agent ? {agent:existing.agent,directory:dirname(existing.file)} : null);
    }
    console.info(`If this stops, continue with: ${commandName()} acp setup --resume ${quoteArgument(directory)}`);
    const claim = await claimSetup(directory,fetcher);
    console.info(`Open this link in a browser where you are signed in to Synauta, and approve this computer:\n  ${claim.url}\nCheck that the page shows fingerprint ${claim.fingerprint}. Open within 24 hours. Approval lasts ten minutes from opening and can be renewed there.`);
    // The normal browser may be on another computer; no browser or shell is launched here.
    let file: string | null = null;
    while (!file) {
      if(cancelled.signal.aborted)throw new Error('Setup cancelled. Use the saved resume command when ready.');
      const result = await pollSetup(directory,fetcher);
      if (result.file) { file=result.file; break; }
      if (result.status !== 'waiting') throw new Error(`Connection request ${result.status}. Run ${commandName()} connect again.`);
      await new Promise(resolve => setTimeout(resolve,2000));
    }
    prompting=false;terminal.close();
    await checkSetup(file);
    if(cancelled.signal.aborted)throw new Error('Setup cancelled. Use the saved reconnect command when ready.');
    return file;
  } finally {prompting=false;terminal.close();process.removeListener('SIGINT',stop);process.removeListener('SIGTERM',stop);process.removeListener('SIGHUP',stop);}
}

/** Connections this installation already has with the server, newest first. */
/**
 * A connection to the same server made by the standard installation, when this
 * one runs with its own SYNAUTA_HOME (a candidate such as synauta-next, or a test home).
 */
export async function otherInstallation(origin: string, env: NodeJS.ProcessEnv = process.env, root = join(userPaths({...env, SYNAUTA_HOME: ''}).data, 'connections')) {
  if (!env.SYNAUTA_HOME?.trim()) return null;
  const found = await existingConnections(root, origin);
  return found.length ? {command: 'synauta', agents: found.reduce((sum, c) => sum + c.agents, 0)} : null;
}
export async function existingConnections(root: string, origin: string) {
  const found: {file: string; agents: number; agent: string | null; modified: number}[] = [];
  for (const name of await readdir(root).catch(() => [] as string[])) {
    const file = join(root, name, 'acp.json');
    try {
      const config = loadAcpConfig(file);
      if (config.connection.server === origin) found.push({file, agents: config.agents.length + (config.unavailable?.length ?? 0), agent: config.connection.instances[0]?.id ?? config.agents[0]?.instanceId ?? null, modified: (await lstat(file)).mtimeMs});
    } catch { /* Not a complete connection of this server. */ }
  }
  return found.sort((a, b) => b.modified - a.modified);
}
/**
 * Adds agents to an existing connection. The connection asks with its own
 * credential, the owner approves in the browser, and the new agents are appended
 * to its local configuration. Restart its service to start them.
 */
export async function extendConnection(file: string, agents: SelectedAgent[], report: (claim: {url: string; fingerprint: string}) => void, signal?: AbortSignal, fetcher: typeof fetch = fetch) {
  const config = loadAcpConfig(file), server = config.connection.server;
  if (config.agents.length + (config.unavailable?.length ?? 0) + agents.length > 32) throw new Error('A connection supports up to 32 agents.');
  const token = (await readPrivate(config.connection.credentialFile)).trim();
  const ask = {agents: agents.map(a => ({localId: a.config.instanceId, name: a.name, kind: a.kind}))};
  const created = DeviceRequestCreated.parse(await requestAgents(server, '/v1/runners/agent-requests', ask, token, fetcher));
  report({url: server + '/#device=' + created.id, fingerprint: created.fingerprint});
  for (;;) {
    if (signal?.aborted) throw new Error('Cancelled. Nothing was added; run the command again when ready.');
    const result = PairingPolled.parse(await request(server, '/v1/runners/agent-requests/poll', {id: created.id}, token, fetcher));
    if (result.status === 'approved') {
      const registrations = result.registrations;
      if (registrations.length !== agents.length || ask.agents.some(a => !registrations.some(r => r.localId === a.localId && r.name === a.name && r.kind === a.kind))) throw new Error('Unexpected registrations from Synauta. Nothing was added.');
      const raw = JSON.parse(await readPrivate(file)) as {connectionFile: string; agents: AgentConfig[]};
      const connectionFile = resolve(dirname(file), raw.connectionFile);
      const connection = JSON.parse(await readPrivate(connectionFile)) as {instances: {id: string}[]};
      const added = agents.map(a => ({...a.config, instanceId: registrations.find(r => r.localId === a.config.instanceId)!.id}));
      await savePrivate(connectionFile, JSON.stringify({...connection, instances: [...connection.instances, ...added.map(a => ({id: a.instanceId}))]}, null, 2)+'\n');
      await savePrivate(file, JSON.stringify({...raw, agents: [...raw.agents, ...added]}, null, 2)+'\n');
      loadAcpConfig(file);
      return file;
    }
    if (result.status !== 'waiting') throw new Error(`Request ${result.status}. Nothing was added.`);
    await new Promise(resolve => setTimeout(resolve, 2000));
  }
}
/** Change where an existing connection's approval requests go. Takes effect when it restarts. */
export async function setApprovals(file: string, mode: 'synauta' | 'terminal') {
  const path = resolve(file);
  const value = JSON.parse(await readPrivate(path)) as Record<string, unknown>;
  loadAcpConfig(path);
  await savePrivate(path, JSON.stringify({...value, approvals: ApprovalMode.parse(mode)}, null, 2)+'\n');
}

/** What to do about an agent's browser tool, pointing to the guide (P4). */
export function browserHint(found: FoundBrowser | null | undefined): string {
  if (found === undefined) return '';
  if (!found) return ' To let it check web pages, add a browser tool to its harness: see docs/browser-use.md.';
  if (found.visible === false || found.persistentProfile === false) return ' For a window you can watch and sign-ins that stay, see docs/browser-use.md.';
  return '';
}
