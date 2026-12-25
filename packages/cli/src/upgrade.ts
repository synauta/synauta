// SPDX-License-Identifier: AGPL-3.0-only
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdir,readFile,readdir,writeFile,rm,realpath,lstat} from 'node:fs/promises';
import {homedir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {currentInstallMethod,currentInstallPrefix,requestUpgrade,clearUpgrade,userPaths,type UpgradeRequest} from '@synauta/runner';
import {loadAcpConfig} from '@synauta/acp';
import {upgradeCommand,UPGRADE_GUIDE,type InstallKind} from '@synauta/contracts';

const exec=promisify(execFile);
const root=()=>join(userPaths().state,'services');
type Service={id:string;config:string;state:string;unit:string;platform:'darwin'|'linux';cli:string;method:InstallKind;unitHash:string;updateCheck?:string;updateCache?:string;home?:string;candidate?:string;command?:string};
export const serviceId=(config:string)=>userPaths().servicePrefix+createHash('sha256').update(config).digest('hex').slice(0,16);
const xml=(value:string)=>value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&apos;');
// systemd expands percent specifiers and dollar variables even in quoted values.
const systemd=(value:string,expandDollar=true)=>'"'+value.replaceAll('\\','\\\\').replaceAll('"','\\"').replaceAll('%','%%').replaceAll('$',()=>expandDollar?'$$':'$')+'"';
export function serviceContents(service:Service,node:string,path:string) {
  const args=[node,service.cli,'acp','connect','--config',service.config];
  const env={PATH:path,...service.updateCheck?{SYNAUTA_UPDATE_CHECK:service.updateCheck}:{},...service.updateCache?{SYNAUTA_UPDATE_CACHE_DIR:service.updateCache}:{},...service.home?{SYNAUTA_HOME:service.home}:{},...service.candidate?{SYNAUTA_CANDIDATE:service.candidate}:{},...service.command?{SYNAUTA_COMMAND:service.command}:{}};
  if(args.concat(Object.values(env)).some(v=>/[\r\n\0]/.test(v)))throw new Error('Service paths must not contain control characters');
  if(service.platform==='darwin')return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>Label</key><string>${service.id}</string><key>ProgramArguments</key><array>${args.map(a=>`<string>${xml(a)}</string>`).join('')}</array><key>RunAtLoad</key><true/><key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict><key>ThrottleInterval</key><integer>30</integer><key>EnvironmentVariables</key><dict>${Object.entries(env).map(([k,v])=>`<key>${k}</key><string>${xml(v)}</string>`).join('')}</dict><key>StandardOutPath</key><string>${xml(join(service.state,'service.log'))}</string><key>StandardErrorPath</key><string>${xml(join(service.state,'service.log'))}</string></dict></plist>\n`;
  return `[Unit]\nDescription=Synauta existing-agent connector\n[Service]\nType=simple\nExecStart=${args.map(arg=>systemd(arg)).join(' ')}\n${Object.entries(env).map(([k,v])=>'Environment='+systemd(k+'='+v,false)).join('\n')}\nRestart=on-failure\nRestartSec=30\nTimeoutStopSec=30\n[Install]\nWantedBy=default.target\n`;
}
async function privateService(path:string):Promise<Service>{
  const stat=await lstat(path);if(!stat.isFile() || stat.mode&0o077)throw new Error('Service record must be a private regular file');
  const service=JSON.parse(await readFile(path,'utf8')) as Service;
  if(service.id!==serviceId(service.config) || service.platform!==process.platform || service.unit!==unitPath(service.id,service.platform))throw new Error('Service record does not match this installation');
  if(service.state!==loadAcpConfig(service.config).connection.stateDirectory || createHash('sha256').update(await readFile(service.unit)).digest('hex')!==service.unitHash)throw new Error('Service configuration changed. Manage this service manually.');
  return service;
}
function unitPath(id:string,platform:string){return platform==='darwin'?join(homedir(),'Library','LaunchAgents',id+'.plist'):join(homedir(),'.config','systemd','user',id+'.service');}
async function control(service:Service,action:'start'|'restart'|'stop') {
  if(service.platform==='darwin') {
    if(action==='start'){
      const loaded=await exec('launchctl',['print',`gui/${process.getuid!()}/${service.id}`]).then(()=>true,()=>false);
      if(loaded)await exec('launchctl',['kickstart',`gui/${process.getuid!()}/${service.id}`]);
      else await exec('launchctl',['bootstrap',`gui/${process.getuid!()}`,service.unit]);
    }
    else await exec('launchctl',action==='stop'?['bootout',`gui/${process.getuid!()}/${service.id}`]:['kickstart','-k',`gui/${process.getuid!()}/${service.id}`]);
  } else {
    if(action==='start')await exec('systemctl',['--user','daemon-reload']);
    await exec('systemctl',['--user',action==='start'?'enable':action, ...(action==='start'?['--now']:[]),service.id+'.service']);
  }
}
async function isRunning(service:Service){
  if(service.platform==='darwin')return exec('launchctl',['print',`gui/${process.getuid!()}/${service.id}`]).then(r=>/\n\s*pid = [1-9][0-9]*\n/.test(r.stdout),()=>false);
  return exec('systemctl',['--user','is-active','--quiet',service.id+'.service']).then(()=>true,()=>false);
}
/** Why this installation cannot run a background service, or null when it can. */
export function serviceSupported():string|null {
  if(process.platform!=='darwin' && process.platform!=='linux')return 'Background services are available on macOS and Linux.';
  const cli=resolve(process.argv[1]??'');
  if(currentInstallMethod()==='source'||cli.includes('/runtime/'))return 'Background services need the published package (npm install -g synauta).';
  return null;
}
export async function installService(file:string,yes:boolean,quiet=false) {
  if(process.platform!=='darwin' && process.platform!=='linux')throw new Error('Managed connector services support macOS and Linux. Use acp connect in a terminal on other platforms.');
  const config=await realpath(resolve(file));const loaded=loadAcpConfig(config);
  const id=serviceId(config),unit=unitPath(id,process.platform);
  // The public bin path survives npm replacement. Never pin a Cellar revision.
  const method=currentInstallMethod();
  const original=resolve(process.argv[1]!);
  const cli=original.replace(/^(.*)\/Cellar\/synauta\/[^/]+\/(.*)$/, '$1/opt/synauta/$2');
  const node=process.execPath.replace(/^(.*)\/Cellar\/node\/[^/]+\/(.*)$/, '$1/opt/node/$2');
  if(cli.includes('/Cellar/') || cli.includes('/runtime/') || currentInstallMethod()==='source')throw new Error('Install the published package and invoke its stable bin path before installing a service.');
  const service:Service={id,config,state:loaded.connection.stateDirectory,unit,platform:process.platform,cli,method,unitHash:'',...process.env.SYNAUTA_UPDATE_CHECK?{updateCheck:process.env.SYNAUTA_UPDATE_CHECK}:{},...process.env.SYNAUTA_UPDATE_CACHE_DIR?{updateCache:process.env.SYNAUTA_UPDATE_CACHE_DIR}:{},...userPaths().home?{home:userPaths().home!}:{},...process.env.SYNAUTA_CANDIDATE?{candidate:process.env.SYNAUTA_CANDIDATE}:{},...process.env.SYNAUTA_COMMAND?{command:process.env.SYNAUTA_COMMAND}:{}};
  const contents=serviceContents(service,node,process.env.PATH ?? '/usr/bin:/bin');
  service.unitHash=createHash('sha256').update(contents).digest('hex');
  if(!quiet)console.info(`Install a user connector service for ${config}. Agent permissions remain unchanged. Steps an agent asks to approve are answered in Synauta if this connection allows it (acp approvals synauta); otherwise they are declined in the background.`);
  if(!yes){console.info('Run again with --yes to install and start this service.');return;}
  const record=join(root(),id+'.json');
  const previous=await lstat(record).then(()=>true,()=>false);
  if(previous){
    const existing=await privateService(record);if(existing.cli!==service.cli)throw new Error('This configuration already has a service from another installation.');
    if(existing.unitHash!==service.unitHash){await updateService(existing,service,contents,record);console.info('Existing owned service updated and started. Confirm its status in Agents & connections.');return;}
    await control(existing,'start');console.info('Existing owned service started. Confirm its status in Agents & connections.');return;
  }
  try{await lstat(join(service.state,'acp.lock'));throw new Error('Stop the existing foreground connector before installing its service.');}catch(e){if(!(e && typeof e==='object' && 'code' in e && e.code==='ENOENT'))throw e;}
  await mkdir(root(),{recursive:true,mode:0o700});await mkdir(dirname(unit),{recursive:true});await mkdir(service.state,{recursive:true,mode:0o700});
  await writeFile(record,JSON.stringify(service),{flag:'wx',mode:0o600});
  try{await writeFile(unit,contents,{flag:'wx',mode:0o600});}
  catch(e){await rm(record);throw e;}
  try{await control(service,'start');}catch{throw new Error('Service files were saved, but the service could not start. Retry the same service install command to reconcile them; agent configuration was preserved.');}
  if(!quiet)console.info('Service installed. Confirm the connection is Online in Agents & connections.');
}
async function services(){
  const names=await readdir(root()).catch(()=>[] as string[]);
  const found:Service[]=[];
  for(const name of names.filter(n=>n.endsWith('.json'))){try{found.push(await privateService(join(root(),name)));}catch{/* Not a service this installation manages. */}}
  return found;
}
/** Restarts the background service of this connection, if it has one, so it picks up added agents. */
export async function restartService(file:string){
  const config=await realpath(resolve(file));
  const service=(await services()).find(s=>s.config===config);
  if(!service)return false;
  await control(service,'restart');return true;
}
/** Starts or stops every background connection this installation manages. */
export async function controlServices(action:'start'|'stop'){
  const all=await services();
  if(!all.length){console.info('No background connection on this computer. Pair one from Synauta with Add agent.');return;}
  for(const service of all){
    if(action==='stop' && !await isRunning(service))continue;
    await control(service,action);
  }
  console.info(action==='start'?`Started ${all.length} background ${all.length===1?'connection':'connections'}. Check that it shows Online in Synauta.`:'Stopped. Background connections start again after a restart, or with acp start.');
}
/** After reconnecting a disconnected connection, stops the old service that still uses its revoked credential. */
export async function retireReplacedServices(file:string){
  const config=await realpath(resolve(file));
  const ids=new Set(loadAcpConfig(config).connection.instances.map(i=>i.id));
  for(const service of await services()){
    if(service.config===config)continue;
    let instances:{id:string}[];
    try{instances=loadAcpConfig(service.config).connection.instances;}catch{continue;}
    if(!instances.some(i=>ids.has(i.id)))continue;
    await control(service,'stop').catch(()=>{});
    if(service.platform==='linux')await exec('systemctl',['--user','disable',service.id+'.service']).catch(()=>{});
    await rm(service.unit,{force:true});await rm(join(root(),service.id+'.json'),{force:true});
    console.info('Stopped the earlier background service of the connection you reconnected.');
  }
}
const pause=async(service:Service,owned:(request:UpgradeRequest)=>void)=>{
  const request=await requestUpgrade(service.state);owned(request);
  for(let n=0;n<60;n++) {
    try {
      const state=JSON.parse(await readFile(join(service.state,'activity.json'),'utf8')) as {status:string;pid:number;request:string;at:string};
      if(state.status==='paused' && state.request===request.token && Date.now()-Date.parse(state.at)<45000 && Number.isInteger(state.pid) && state.pid>0){process.kill(state.pid,0);return;}
    }catch{/* Wait for the running connector's acknowledgement. */}
    await new Promise(resolve=>setTimeout(resolve,500));
  }
  throw new Error('Connector did not become idle. No package was changed. Finish its current work and try again.');
};
async function waitStopped(service:Service){
  for(let n=0;n<60;n++){
    try{await lstat(join(service.state,'acp.lock'));}catch(e){if(e && typeof e==='object' && 'code' in e && e.code==='ENOENT')return;throw e;}
    await new Promise(resolve=>setTimeout(resolve,500));
  }
  throw new Error('The connector did not finish stopping. Check its service before restarting; pairing was preserved.');
}
// Rewrites an unmodified owned unit, for example to adopt a newer restart policy.
// A running connector is first paused at idle so no agent turn is interrupted.
async function updateService(existing:Service,next:Service,contents:string,record:string){
  const running=await isRunning(existing);let request:UpgradeRequest|undefined;
  try{
    if(running){await pause(existing,value=>{request=value;});await control(existing,'stop');await waitStopped(existing);}
    else if(existing.platform==='darwin')await control(existing,'stop').catch(()=>{});
    await writeFile(existing.unit,contents,{mode:0o600});await writeFile(record,JSON.stringify(next),{mode:0o600});
  }finally{if(request)await clearUpgrade(existing.state,request);}
  try{await control(next,'start');}catch{throw new Error('Service files were updated, but the service could not start. Retry the same service install command; agent configuration was preserved.');}
}
export function upgradePlan(method:InstallKind) {
  if(method==='npm')return {command:upgradeCommand(method),file:'npm',args:['install','-g','synauta@latest']};
  if(method==='homebrew')return {command:upgradeCommand(method),file:'brew',args:['upgrade','synauta/tap/synauta']};
  return null;
}
export async function upgradeRunner(yes:boolean) {
  // A candidate build is replaced by its installer, never by the public registry.
  if(process.env.SYNAUTA_CANDIDATE)throw new Error(`This is candidate build ${process.env.SYNAUTA_CANDIDATE}. Update it by reinstalling the candidate; no package or service was changed.`);
  const method=currentInstallMethod(),plan=upgradePlan(method);
  console.info(`Installation: ${method}. Upgrade guide: ${UPGRADE_GUIDE}`);
  if(!plan){console.info('Installation method is not a supported global package installation. Update using the original installation method; no command was run.');if(yes)throw new Error('Cannot safely choose an upgrade command for this installation.');return;}
  console.info(plan.command);
  console.info('Saved pairing and agent configuration are preserved. Foreground connectors must be stopped and restarted manually when idle.');
  if(!yes){console.info('Run synauta upgrade --yes to apply this upgrade and restart services installed by Synauta.');return;}
  const expected=currentInstallPrefix();
  const managerPrefix=(await exec(plan.file,method==='npm'?['prefix','--global']:['--prefix'],{timeout:10000})).stdout.trim();
  if(!expected || !managerPrefix.startsWith('/') || await realpath(managerPrefix)!==await realpath(expected))throw new Error('The package manager on PATH targets a different installation. Use the npm or Homebrew belonging to this Synauta installation; no package or service was changed.');
  let records:string[]=[];try{records=(await readdir(root())).filter(name=>name.endsWith('.json'));}catch(e){if(!(e && typeof e==='object' && 'code' in e && e.code==='ENOENT'))throw e;}
  const recorded=await Promise.all(records.map(name=>privateService(join(root(),name))));
  const currentCli=resolve(process.argv[1]!).replace(/^(.*)\/Cellar\/synauta\/[^/]+\/(.*)$/, '$1/opt/synauta/$2');
  const services=recorded.filter(service=>service.method===method && service.cli===currentCli);
  if(services.length!==recorded.length)console.info('Services installed by another package manager are unchanged; upgrade them using their original installation.');
  const active:Service[]=[];for(const service of services)if(await isRunning(service))active.push(service);
  const paused:{service:Service;request:UpgradeRequest}[]=[];
  try {
    for(const service of active){await pause(service,request=>paused.push({service,request}));}
    // No shell, no sudo, no server-supplied command. Package managers retain
    // their normal registry and permission policy.
    try {
      if(method==='homebrew')await exec('brew',['update'],{timeout:180000});
      await exec(plan.file,plan.args,{timeout:180000,maxBuffer:1024*1024});
    }catch{throw new Error('The package-manager upgrade failed. No connector service was restarted. Check the installed version and run the displayed command manually to diagnose the failure.');}
    for(const service of active){await control(service,'stop');await waitStopped(service);await clearUpgrade(service.state,paused.find(p=>p.service===service)!.request);await control(service,'start');}
    console.info(`Package upgraded. ${active.length} running owned services were restarted; stopped services remain stopped. Confirm the new running version in Agents & connections. Restart any foreground connectors using their saved acp connect command.`);
  } finally {for(const item of paused)await clearUpgrade(item.service.state,item.request);}
    // The skill comes from the new version, so the new version writes it.
    try{const updated=await exec(process.execPath,[currentCli,'assistant','update'],{timeout:30000});if(updated.stdout.trim())console.info(updated.stdout.trim());}
    catch{console.info('The skill for your assistant could not be checked. Run: synauta assistant update');}
}
