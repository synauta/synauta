// SPDX-License-Identifier: AGPL-3.0-only
import {randomUUID} from 'node:crypto';
import {readFile,writeFile,rm,lstat} from 'node:fs/promises';
import {join} from 'node:path';
export type UpgradeRequest={token:string;pid:number;expiresAt:number};
const path=(state:string)=>join(state,'upgrade-request');
async function stored(state:string):Promise<UpgradeRequest|null>{
  try {
    const stat=await lstat(path(state));if(!stat.isFile() || stat.mode&0o077)return null;
    const value=JSON.parse(await readFile(path(state),'utf8')) as UpgradeRequest;
    return /^[a-f0-9-]{36}$/.test(value.token) && Number.isSafeInteger(value.pid) && value.pid>0 && Number.isFinite(value.expiresAt)?value:null;
  }catch{return null;}
}
function alive(request:UpgradeRequest){
  if(Date.now()>=request.expiresAt)return false;
  try{process.kill(request.pid,0);return true;}catch(e){return Boolean(e && typeof e==='object' && 'code' in e && e.code==='EPERM');}
}
export async function activeUpgrade(state:string){const request=await stored(state);return request && alive(request)?request:null;}
export async function clearUpgrade(state:string,request:UpgradeRequest){if((await stored(state))?.token===request.token)await rm(path(state),{force:true});}
export async function requestUpgrade(state:string):Promise<UpgradeRequest>{
  const previous=await stored(state);
  if(previous && !alive(previous))await clearUpgrade(state,previous);
  const request={token:randomUUID(),pid:process.pid,expiresAt:Date.now()+30*60*1000};
  try{await writeFile(path(state),JSON.stringify(request),{mode:0o600,flag:'wx'});}catch{throw new Error('An upgrade request already exists or cannot be written. Finish the other upgrade before retrying.');}
  return request;
}
