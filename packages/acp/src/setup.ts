// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, lstat, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { delimiter, isAbsolute, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { createInterface } from 'node:readline/promises';
import { z } from 'zod';
import { AgentKind, PairingClaim, PairingClaimed, PairingCode, PairingPolled, RoomLimits, ModelView, type PairingAgentInput, type RemoteWork } from '@synauta/contracts';
import { userPaths, computerName } from '@synauta/runner';
import { agentConfigSchema, loadAcpConfig, type AgentConfig } from './config.js';
import { AcpExecutor } from './adapter.js';
import { terminalPermission } from './permissions.js';

const pendingSchema = z.strictObject({server: z.string(), claim: PairingClaim, agents: z.array(agentConfigSchema).min(1).max(16), pairingId: z.uuid().optional()});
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

// Selection is local. Finding a program does not run it or inspect its account.
export async function selectAgent(ask: Ask, find = findExecutable): Promise<SelectedAgent> {
  const kind = AgentKind.parse(await ask('Agent type: codex, claude, hermes, or custom','codex'));
  let harness: AgentConfig['harness'];
  let suggested = '';
  let defaultArgs: string[] = [];
  if (kind === 'codex' || kind === 'claude') {
    const found = await find(process.env[kind === 'codex' ? 'CODEX_PATH' : 'CLAUDE_CODE_EXECUTABLE'] ?? kind);
    const selected = await ask('Existing '+kind+' executable (absolute path)',found ?? '');
    const binary = isAbsolute(selected) ? await find(selected) : null;
    if (!binary) throw new Error('Select an existing executable by its absolute path. Sign in to that agent normally before connecting.');
    harness = {kind,executable:binary};
    const adapter = kind === 'codex' ? 'codex-acp' : 'claude-agent-acp';
    suggested = await find(adapter) ?? await find(join(userPaths().data,'acp-adapters/node_modules/.bin',adapter)) ?? await find(join(homedir(),'.local/share/synauta/acp-adapters/node_modules/.bin',adapter)) ?? '';
    if (!suggested) console.info(`ACP adapter not found: ${adapter}. Install the adapter for your existing agent using its official instructions, then run setup again. Synauta does not install or replace the agent.`);
  } else if (kind === 'hermes') {
    suggested = await find('hermes') ?? '';
    console.info('Hermes provides its own ACP entry point. Use an existing Hermes installation with ACP support. No separate Synauta adapter is needed.');
    console.info('An explicit profile selects an existing Hermes configuration. Leave it blank to keep Hermes\' own profile selection; Synauta does not create profiles.');
  }
  const commandInput = await ask(kind === 'hermes' ? 'Existing Hermes executable (absolute path)' : 'ACP executable (absolute path)',suggested);
  const command = isAbsolute(commandInput) ? await find(commandInput) : null;
  if (!command) throw new Error('Select an installed ACP executable by its absolute path.');
  if (kind === 'hermes') {
    const profile = z.string().max(100).regex(/^[^\p{Cc}]*$/u).parse(await ask('Existing Hermes profile (optional; Enter keeps Hermes selection)'));
    defaultArgs = profile ? ['--profile',profile,'acp'] : ['acp'];
    console.info('If ACP is unavailable, follow https://hermes-agent.nousresearch.com/docs/user-guide/features/acp using your existing installation.');
  }
  const args = z.array(z.string().max(4096)).max(64).parse(JSON.parse(await ask('ACP arguments as a JSON array',JSON.stringify(defaultArgs))));
  const cwd = resolve(await ask('Working directory for this agent',process.cwd()));
  if (!(await lstat(cwd)).isDirectory() || args.some(a => a.includes('\0'))) throw new Error('Invalid local agent configuration.');
  console.info('The display name is a label in Synauta. It does not select an account or profile.');
  const name = await ask('Name shown in Synauta',{codex:'Codex',claude:'Claude Code',hermes:'Hermes',custom:'My agent'}[kind]);
  return {name,kind,config:{instanceId:randomUUID(),command,args,cwd,...(harness ? {harness} : {})}};
}

export async function startSetup(server: string, code: string, deviceName: string, agents: SelectedAgent[], root: string) {
  const origin = setupOrigin(server);
  const token = randomBytes(32).toString('hex');
  const claim = PairingClaim.parse({code, deviceName, credentialHash:createHash('sha256').update(token).digest('hex'), agents:agents.map(a => ({localId:a.config.instanceId,name:a.name,kind:a.kind}))});
  await privateDirectory(root);
  const directory = join(root, randomUUID()); await mkdir(directory, {mode:0o700});
  // Persist the locally generated credential before any network side effect.
  await writeFile(join(directory,'credential'), token+'\n', {flag:'wx',mode:0o600});
  const pending = pendingSchema.parse({server:origin, claim, agents:agents.map(a => a.config)});
  await savePrivate(join(directory,'setup.json'),JSON.stringify(pending,null,2)+'\n');
  return directory;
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
  const {pending,token} = await loadSetup(directory);
  const fingerprint = pending.claim.credentialHash.slice(0,16).toUpperCase().match(/.{4}/g)!.join('-');
  if (!pending.pairingId) {
    const result = PairingClaimed.parse(await request(pending.server,'/v1/agent-pairings/claim',pending.claim,token,fetcher));
    if (result.fingerprint !== fingerprint) throw new Error('Pairing fingerprint mismatch.');
    pending.pairingId = result.id;
    await savePrivate(join(directory,'setup.json'),JSON.stringify(pending,null,2)+'\n');
  }
  return {id:pending.pairingId, fingerprint, url:pending.server+'/#pairing='+pending.pairingId};
}
export async function pollSetup(directory: string, fetcher: typeof fetch = fetch) {
  const {pending, token} = await loadSetup(directory);
  if (!pending.pairingId) throw new Error('Claim this setup first.');
  const result = PairingPolled.parse(await request(pending.server,'/v1/agent-pairings/poll',{id:pending.pairingId},token,fetcher));
  if (result.status !== 'approved') return {status:result.status, file:null};
  const registrations = result.registrations;
  if (registrations.length !== pending.agents.length || new Set(registrations.map(r => r.id)).size !== registrations.length || new Set(registrations.map(r => r.localId)).size !== registrations.length || pending.claim.agents.some(a => !registrations.some(r => r.localId === a.localId && r.name === a.name && r.kind === a.kind))) throw new Error('Unexpected pairing registration.');
  await savePrivate(join(directory,'connection.json'),JSON.stringify({server:pending.server,credentialFile:'credential',stateDirectory:'state',instances:registrations.map(r => ({id:r.id}))},null,2)+'\n');
  const agents = pending.agents.map(a => ({...a,instanceId:registrations.find(r => r.localId === a.instanceId)!.id}));
  const file = join(directory,'acp.json');
  await savePrivate(file,JSON.stringify({connectionFile:'connection.json',agents},null,2)+'\n');
  if (loadAcpConfig(file).unavailable?.length) throw new Error('A selected working directory is missing. Choose an existing folder and resume setup.');
  return {status:result.status,file};
}
export async function checkSetup(file: string, replyTest: boolean) {
  const config = loadAcpConfig(file); const executor = new AcpExecutor(config,terminalPermission);
  const cancelled = new AbortController();
  const stop = () => {cancelled.abort();void executor.close();};
  process.once('SIGINT',stop);process.once('SIGTERM',stop);process.once('SIGHUP',stop);
  try {
    await executor.start(); console.info('ACP handshake succeeded. Agent login and replies are checked separately.');
    if(cancelled.signal.aborted)throw new Error('Connection check cancelled. Use the saved reconnect command when ready.');
    if (replyTest) for (const agent of config.agents) {
      const caps = executor.capabilities(agent.instanceId), messageId = randomUUID();
      const work: RemoteWork = {lease:{runId:randomUUID(),fencingToken:1,expiresAt:new Date(Date.now()+120000).toISOString()},instance:ModelView.parse({id:agent.instanceId,name:'Connection check',kind:'agent',adapter:'external-agent',providerRef:'external',model:'user-owned',executionTarget:'runner:'+randomUUID(),enabled:true}),capabilities:caps,roomId:randomUUID(),participantId:randomUUID(),handle:'agent',collaborative:false,deadlineAt:new Date(Date.now()+120000).toISOString(),limits:RoomLimits.parse({}),context:{participants:['agent'],fromSeq:1,uptoSeq:1,triggerMessageId:messageId,roomTitle:'Connection check',messages:[{id:messageId,seq:1,author:'Owner',body:'Reply with "Synauta connection ready". Do not use tools or change files.',late:false,attachments:[]}],summary:null},nativeSession:null,repositoryBindingId:null};
      const result = await executor.execute(work,AbortSignal.any([cancelled.signal,AbortSignal.timeout(120000)]),async () => {},async () => {throw new Error('No files are part of a connection check.');});
      if (!result.text.trim()) throw new Error('Reply check failed. Check the selected agent\'s normal login and terminal permissions.');
      console.info('Real reply check succeeded for one selected agent.');
    }
  } finally { await executor.close();process.removeListener('SIGINT',stop);process.removeListener('SIGTERM',stop);process.removeListener('SIGHUP',stop); }
}
export async function setupAcp(options: {server?: string; code?: string; resume?: string}) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('Run setup in an interactive terminal on the agent computer.');
  if (process.platform === 'win32') throw new Error('This setup wizard currently supports macOS and Linux. Use manual ACP configuration for other platforms.');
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
      const code = PairingCode.parse((options.code ?? await ask('Pairing code from Add agent in Synauta')).toUpperCase());
      const agents: SelectedAgent[] = [];
      console.info('Select an agent type, then confirm its local program and working directory. You can add multiple agents, including more than one of the same type.');
      do {
        agents.push(await selectAgent(ask));
      } while (agents.length < 16 && (await ask('Add another existing agent? yes/no','no')).toLowerCase() === 'yes');
      const deviceName = await ask('Connection name',computerName());
      for(const agent of agents)console.info(JSON.stringify({name:agent.name,kind:agent.kind,command:agent.config.command,args:agent.config.args,cwd:agent.config.cwd,harness:agent.config.harness},null,2));
      console.info('Selected local programs will run in the chosen directories with their normal tools, permissions, accounts and billing. Synauta stores only its own connection credential.');
      if ((await ask('Continue with these selections? yes/no','no')).toLowerCase() !== 'yes') throw new Error('Setup cancelled before pairing.');
      directory = await startSetup(server,code,deviceName,agents,join(userPaths().data,'connections'));
    }
    console.info('Resume if interrupted: synauta acp setup --resume '+quoteArgument(directory));
    const claim = await claimSetup(directory,fetcher);
    console.info(`Open ${claim.url}\nCompare fingerprint ${claim.fingerprint} in your browser, then approve the connection.`);
    // The normal browser may be on another computer; no browser or shell is launched here.
    let file: string | null = null;
    const deadline = Date.now()+10*60*1000;
    while (Date.now() < deadline) {
      if(cancelled.signal.aborted)throw new Error('Setup cancelled. Use the saved resume command when ready.');
      const result = await pollSetup(directory,fetcher);
      if (result.file) { file=result.file; break; }
      if (!['waiting','review'].includes(result.status)) throw new Error(`Pairing ${result.status}. Start a new pairing from Synauta.`);
      await new Promise(resolve => setTimeout(resolve,2000));
    }
    if (!file) throw new Error('Approval wait expired. Resume to recover a completed approval, or create a new pairing.');
    console.info('Connection saved. Reconnect with: synauta acp connect --config '+quoteArgument(file));
    const replyTest = (await ask('Send one short real reply check per agent? Uses their existing accounts and billing. yes/no','no')).toLowerCase() === 'yes';
    prompting=false;terminal.close();
    await checkSetup(file,replyTest);
    if(cancelled.signal.aborted)throw new Error('Setup cancelled. Use the saved reconnect command when ready.');
    return file;
  } finally {prompting=false;terminal.close();process.removeListener('SIGINT',stop);process.removeListener('SIGTERM',stop);process.removeListener('SIGHUP',stop);}
}
