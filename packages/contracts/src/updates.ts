// SPDX-License-Identifier: Apache-2.0
// Node-only public release metadata client. No credentials or workspace data.
import {mkdir, open, readFile, rename, rm, stat, writeFile} from 'node:fs/promises';
import {dirname} from 'node:path';
import {BUILD_INFO, SoftwareVersion, compareVersions, releaseNotes} from './version.js';

export const UPDATE_INTERVAL = 24 * 60 * 60 * 1000;
export type UpdateResult = {status:'disabled'|'available'|'current'|'unavailable'; checkedAt:string|null; latestVersion:string|null; releaseUrl:string|null};
type Cache = {checkedAt:string; latestVersion:string|null; noticeAt?:string};
const endpoints={npm:'https://registry.npmjs.org/synauta/latest',github:'https://api.github.com/repos/synauta/synauta/releases/latest'};
const empty=(status:UpdateResult['status']):UpdateResult=>({status,checkedAt:null,latestVersion:null,releaseUrl:null});
export class UpdateChecker {
  constructor(readonly file:string, readonly source:keyof typeof endpoints, private readonly options:{fetcher?:typeof fetch;now?:()=>number;env?:NodeJS.ProcessEnv;disabled?:boolean}={}){}
  private now(){return this.options.now?.() ?? Date.now();}
  private enabled(){const env=this.options.env ?? process.env;return !this.options.disabled && env.SYNAUTA_UPDATE_CHECK!=='0' && !env.CI && !env.VITEST;}
  private async read():Promise<Cache|null>{
    try {
      const data=JSON.parse(await readFile(this.file,'utf8')) as Cache;
      if(!Number.isFinite(Date.parse(data.checkedAt)) || data.latestVersion!==null && !SoftwareVersion.safeParse(data.latestVersion).success)return null;
      return data;
    }catch{return null;}
  }
  private result(data:Cache|null):UpdateResult {
    if(!data)return empty('unavailable');
    return {checkedAt:data.checkedAt,latestVersion:data.latestVersion,releaseUrl:data.latestVersion?releaseNotes(data.latestVersion):null,
      status:data.latestVersion ? compareVersions(data.latestVersion,BUILD_INFO.version)>0?'available':'current' : 'unavailable'};
  }
  private async save(data:Cache){const path=this.file+`.${process.pid}.tmp`;await writeFile(path,JSON.stringify(data),{mode:0o600});await rename(path,this.file);}
  private async locked<T>(fn:()=>Promise<T>):Promise<T|undefined>{
    await mkdir(dirname(this.file),{recursive:true,mode:0o700});
    const path=this.file+'.lock';
    try{const lock=await open(path,'wx',0o600);await lock.close();}
    catch {
      // A crash leaves the attempted-check timestamp in the cache. Recover only
      // an abandoned lock; the timestamp still fences the next network request.
      try{if(this.now()-(await stat(path)).mtimeMs>60000)await rm(path);}catch{/* Another process may own it. */}
      return undefined;
    }
    try{return await fn();}finally{await rm(path,{force:true});}
  }
  async check():Promise<UpdateResult>{
    if(!this.enabled())return empty('disabled');
    try {
      const cache=await this.read();
      if(cache && this.now()-Date.parse(cache.checkedAt)<UPDATE_INTERVAL)return this.result(cache);
      return await this.locked(async()=>{
        const previous=await this.read();
        if(previous && this.now()-Date.parse(previous.checkedAt)<UPDATE_INTERVAL)return this.result(previous);
        // Persist before requesting: failures and process crashes cannot cause
        // repeated network requests on restart. Fail closed if storage fails.
        const current:Cache={checkedAt:new Date(this.now()).toISOString(),latestVersion:null,...previous?.noticeAt?{noticeAt:previous.noticeAt}:{}};
        await this.save(current);
        try {
          const response=await (this.options.fetcher ?? fetch)(endpoints[this.source],{redirect:'error',signal:AbortSignal.timeout(4000),headers:{'user-agent':`Synauta/${BUILD_INFO.version}`,accept:'application/json'}});
          if(!response.ok || !response.body)throw new Error('Unavailable');
          const reader=response.body.getReader();let size=0;const chunks:Uint8Array[]=[];
          try {for(;;){const {value,done}=await reader.read();if(done)break;size+=value.length;if(size>262144)throw new Error('Metadata too large');chunks.push(value);}}finally{await reader.cancel();}
          const data=JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string,unknown>;
          const value=this.source==='npm'?data.version:typeof data.tag_name==='string' && data.draft===false && data.prerelease===false?data.tag_name.replace(/^(server-)?v/,''):null;
          const version=SoftwareVersion.parse(value);
          if(version.includes('-'))throw new Error('Stable releases only');
          current.latestVersion=version;await this.save(current);
        }catch{/* No exception objects or private paths in notices. */}
        return this.result(current);
      }) ?? this.result(await this.read());
    }catch{return empty('unavailable');}
  }
  async notice():Promise<string|null>{
    const result=await this.check();if(result.status!=='available')return null;
    return await this.claimNotice() ? `Synauta ${result.latestVersion} is available; run synauta runner upgrade. ${result.releaseUrl}` : null;
  }
  async claimNotice():Promise<boolean> {
    try{return await this.locked(async()=>{
      const cache=await this.read() ?? {checkedAt:new Date(0).toISOString(),latestVersion:null};
      if(cache.noticeAt && this.now()-Date.parse(cache.noticeAt)<UPDATE_INTERVAL)return false;
      await this.save({...cache,noticeAt:new Date(this.now()).toISOString()});return true;
    }) ?? false;}catch{return false;}
  }
}
