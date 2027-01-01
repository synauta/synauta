// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { z } from '@hono/zod-openapi';

export interface GitHubConfig { clientId: string; clientSecret: string; ownerId: string }
export interface TrialAccessConfig {
  serverUrl:string; realm:string; serviceClientId:string; serviceClientSecret:string;
  targetClientUuid:string;
}
export interface OidcConfig {
  issuer: string; clientId: string; clientSecret: string;
  bootstrapSubject: string; accessRole: string; maxWorkspaces: number;
  providers: {github: string; google: string};
  accountUrl?: string;
  trialAccess?: TrialAccessConfig;
}
export interface LoginConfig { ownerKeyLogin: boolean; github?: GitHubConfig; oidc?: OidcConfig }
const identifier = z.string().min(1).max(255).regex(/^[!-~]+$/);
const trialAccessFile = z.strictObject({
  serverUrl:z.url().refine(value=>{const u=new URL(value);return ['https:','http:'].includes(u.protocol)&&u.origin===value&&!u.username&&!u.password;}),
  allowInsecureHttp:z.boolean().default(false), realm:z.string().regex(/^[A-Za-z0-9_-]{1,100}$/),
  serviceClientId:identifier,serviceClientSecretFile:z.string().min(1),targetClientUuid:z.string().uuid(),
}).refine(value=>value.serverUrl.startsWith('https:')||value.allowInsecureHttp);
const oidcFile = z.strictObject({
  issuer: z.url().refine(value => { const url = new URL(value); return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash && !value.endsWith('/'); }),
  clientId: identifier, clientSecretFile: z.string().min(1), bootstrapSubject: identifier,
  accessRole: identifier.default('synauta-user'), maxWorkspaces: z.number().int().min(1).max(1000).default(100),
  accountUrl: z.url().refine(value => { const url = new URL(value); return url.protocol === 'https:' && !url.username && !url.password; }).optional(),
  providers: z.strictObject({github: identifier, google: identifier}).default({github: 'github', google: 'google'}),
  trialAccess:trialAccessFile.optional(),
});
const FileConfig = z.strictObject({ownerKeyLogin: z.boolean().optional(), github: z.strictObject({
  clientId: z.string().regex(/^[A-Za-z0-9_.-]{1,100}$/), clientSecretFile: z.string().min(1), ownerId: z.string().regex(/^[1-9][0-9]{0,19}$/)
}).optional(), oidc: oidcFile.optional()}).refine(config => !(config.github && config.oidc));
export function loadLoginConfig(file: string | undefined, origin: string): LoginConfig {
  const ownerKeyLogin = new URL(origin).protocol === 'http:';
  if (!file) {
    if (!ownerKeyLogin) throw new Error('Configure browser login before serving a remote browser');
    return {ownerKeyLogin};
  }
  try {
    const parsed = FileConfig.parse(JSON.parse(readFileSync(file, 'utf8')));
    if (parsed.oidc) {
      const {clientSecretFile, accountUrl, trialAccess, ...oidc} = parsed.oidc;
      const clientSecret = readFileSync(resolve(dirname(file), clientSecretFile), 'utf8').trim();
      if (!/^[\x21-\x7e]{20,1024}$/.test(clientSecret)) throw new Error('Invalid');
      let admission:TrialAccessConfig|undefined;
      if(trialAccess){
        const {serviceClientSecretFile,serverUrl,realm,serviceClientId,targetClientUuid}=trialAccess;
        const values={serverUrl,realm,serviceClientId,targetClientUuid};
        const serviceClientSecret=readFileSync(resolve(dirname(file),serviceClientSecretFile),'utf8').trim();
        if(!/^[\x21-\x7e]{20,1024}$/.test(serviceClientSecret)||new URL(oidc.issuer).pathname!==`/realms/${values.realm}`||values.serviceClientId===oidc.clientId)throw new Error('Invalid');
        admission={...values,serviceClientSecret};
      }
      return {ownerKeyLogin: parsed.ownerKeyLogin ?? false, oidc: {...oidc, clientSecret, ...(accountUrl ? {accountUrl} : {}),...(admission?{trialAccess:admission}:{})}};
    }
    if (!parsed.github) {
      if (!(parsed.ownerKeyLogin ?? ownerKeyLogin)) throw new Error('No browser login method');
      return {ownerKeyLogin: true};
    }
    const clientSecret = readFileSync(resolve(dirname(file), parsed.github.clientSecretFile), 'utf8').trim();
    if (!/^[\x21-\x7e]{20,256}$/.test(clientSecret)) throw new Error('Invalid');
    return {ownerKeyLogin: parsed.ownerKeyLogin ?? ownerKeyLogin, github: {clientId: parsed.github.clientId, ownerId: parsed.github.ownerId, clientSecret}};
  } catch { throw new Error('Login configuration unavailable or invalid'); }
}
