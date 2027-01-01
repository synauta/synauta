// SPDX-License-Identifier: AGPL-3.0-only
import {createHash} from 'node:crypto';
import {z} from '@hono/zod-openapi';
import {TrialUser, type TrialUserView} from '@synauta/contracts';
import type {OidcConfig} from './auth-config.js';
import {DomainError} from './errors.js';

const User=z.object({id:z.string().uuid(),username:z.string().max(1024),email:z.string().max(1024).optional(),
  firstName:z.string().max(1024).optional(),lastName:z.string().max(1024).optional(),emailVerified:z.boolean().optional(),
  enabled:z.boolean(),serviceAccountClientId:z.string().optional()});
const Role=z.object({id:z.string().uuid(),name:z.string(),containerId:z.string(),clientRole:z.boolean(),composite:z.boolean()});
const Providers=z.array(z.object({identityProvider:z.string().max(255)})).max(100);
const unavailable=()=>new DomainError('trial_access_unavailable',503);
const encode=encodeURIComponent;

/** Uses a dedicated, narrowly scoped service account. No browser-supplied URLs,
 * realm names, role names, credentials, profile writes or general admin proxy. */
export class TrialAccess {
  private changing=false;
  constructor(private readonly oidc:OidcConfig,private readonly fetcher:typeof fetch=fetch) {
    if(!oidc.trialAccess)throw unavailable();
  }
  private get config(){return this.oidc.trialAccess!;}
  private async json(url:string,init:RequestInit):Promise<unknown>{
    try{
      const response=await this.fetcher(url,{...init,redirect:'error',signal:AbortSignal.timeout(8000)});
      if(!response.ok)throw unavailable();
      if(response.status===204)return null;
      if(!response.body)throw unavailable();
      const reader=response.body.getReader();const parts:Uint8Array[]=[];let size=0;
      try{while(true){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>1024*1024)throw unavailable();parts.push(part.value);}}
      finally{void reader.cancel();}
      return JSON.parse(Buffer.concat(parts).toString('utf8')) as unknown;
    }catch{throw unavailable();}
  }
  private async access(){
    const c=this.config;
    const value=z.object({access_token:z.string().min(1).max(16384)}).parse(await this.json(`${c.serverUrl}/realms/${c.realm}/protocol/openid-connect/token`,{
      method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},
      body:new URLSearchParams({grant_type:'client_credentials',client_id:c.serviceClientId,client_secret:c.serviceClientSecret}),
    }));
    return async (path:string,method='GET',body?:unknown)=>this.json(`${c.serverUrl}/admin/realms/${c.realm}/${path}`,{
      method,headers:{authorization:`Bearer ${value.access_token}`,...(body?{'content-type':'application/json'}:{})},
      ...(body?{body:JSON.stringify(body)}:{}),
    });
  }
  private async role(api:Awaited<ReturnType<TrialAccess['access']>>){
    const target=`clients/${this.config.targetClientUuid}`;
    const client=z.object({id:z.string(),clientId:z.string()}).parse(await api(target));
    const role=Role.parse(await api(`${target}/roles/${encode(this.oidc.accessRole)}`));
    if(client.clientId!==this.oidc.clientId||client.id!==this.config.targetClientUuid||role.containerId!==client.id||role.name!==this.oidc.accessRole||!role.clientRole||role.composite)throw unavailable();
    return role;
  }
  private async view(api:Awaited<ReturnType<TrialAccess['access']>>,user:z.infer<typeof User>,role:z.infer<typeof Role>):Promise<TrialUserView>{
    if(user.serviceAccountClientId)throw new DomainError('trial_account_protected',409);
    const path=`users/${user.id}`;
    const direct=z.array(Role).parse(await api(`${path}/role-mappings/clients/${this.config.targetClientUuid}`));
    const effective=z.array(Role).parse(await api(`${path}/role-mappings/clients/${this.config.targetClientUuid}/composite`));
    const providers=Providers.parse(await api(`${path}/federated-identity`)).map(p=>p.identityProvider).sort();
    const access=user.id===this.oidc.bootstrapSubject?'protected':direct.some(r=>r.id===role.id)?'approved':effective.some(r=>r.id===role.id)?'inherited':'pending';
    const values={id:user.id,username:user.username,email:user.email??null,name:[user.firstName,user.lastName].filter(Boolean).join(' '),
      enabled:user.enabled,emailVerified:user.emailVerified??false,providers,access};
    return TrialUser.parse({...values,revision:createHash('sha256').update(JSON.stringify(values)).digest('hex')});
  }
  async list(offset:number,search:string){
    try{
      const api=await this.access(),role=await this.role(api);
      const query=new URLSearchParams({first:String(offset),max:'26',briefRepresentation:'false',...(search?{search}:{})});
      const users=z.array(User).max(26).parse(await api('users?'+query));
      const visible=users.slice(0,25).filter(u=>!u.serviceAccountClientId),views:TrialUserView[]=[];
      // Bound concurrent upstream requests, even for a full page.
      for(let i=0;i<visible.length;i+=4)views.push(...await Promise.all(visible.slice(i,i+4).map(u=>this.view(api,u,role))));
      return {users:views,nextOffset:users.length>25?offset+25:null};
    }catch(error){if(error instanceof DomainError)throw error;throw unavailable();}
  }
  async change(id:string,action:'approve'|'revoke',revision:string){
    if(id===this.oidc.bootstrapSubject)throw new DomainError('trial_account_protected',409);
    if(this.changing)throw new DomainError('trial_access_busy',409);
    this.changing=true;
    try{
      const api=await this.access(),role=await this.role(api);
      const user=User.parse(await api(`users/${encode(id)}`));
      if(user.id!==id)throw unavailable();
      const before=await this.view(api,user,role);
      if(before.revision!==revision)throw new DomainError('trial_account_changed',409);
      if(action==='approve'&&(!before.enabled||!before.providers.some(p=>Object.values(this.oidc.providers).includes(p))))throw new DomainError('trial_account_not_eligible',409);
      if(before.access==='inherited')throw new DomainError('trial_access_inherited',409);
      if(before.access!==(action==='approve'?'pending':'approved'))throw new DomainError('trial_account_changed',409);
      // Exactly one configured non-composite role; upstream auditing records the
      // service actor. Never alter default roles, groups or identity mappings.
      console.info(JSON.stringify({event:'trial_access_change',phase:'requested',operator:this.oidc.bootstrapSubject,subject:id,action}));
      try{
        await api(`users/${id}/role-mappings/clients/${this.config.targetClientUuid}`,action==='approve'?'POST':'DELETE',[role]);
        const after=await this.view(api,User.parse(await api(`users/${id}`)),role);
        if(after.access!==(action==='approve'?'approved':'pending'))throw unavailable();
        console.info(JSON.stringify({event:'trial_access_change',phase:'confirmed',operator:this.oidc.bootstrapSubject,subject:id,action}));
        return after;
      }catch{
        console.info(JSON.stringify({event:'trial_access_change',phase:'unconfirmed',operator:this.oidc.bootstrapSubject,subject:id,action}));
        throw new DomainError('trial_change_unconfirmed',503);
      }
    }catch(error){if(error instanceof DomainError)throw error;throw unavailable();}
    finally{this.changing=false;}
  }
}
