// SPDX-License-Identifier: AGPL-3.0-only
import {randomBytes} from 'node:crypto';
import {OpenAPIHono} from '@hono/zod-openapi';
import {bodyLimit} from 'hono/body-limit';
import {HTTPException} from 'hono/http-exception';
import {serveStatic} from '@hono/node-server/serve-static';
import type {OidcConfig} from './auth-config.js';
import {BrowserAuth} from './browser-auth.js';
import {registerAuth} from './auth-routes.js';
import {DomainError} from './errors.js';
import {TrialAccess} from './trial-access.js';
import {registerTrialAccess} from './trial-access-routes.js';

/** Separate platform process: no workspace database, attachments, agents or
 * owner-token login. A workspace session never authenticates to this console. */
export function createConsole({origin,oidc,webRoot,fetcher,auth=new BrowserAuth(randomBytes(32).toString('hex'),origin,oidc.bootstrapSubject)}:
  {origin:string;oidc:OidcConfig;webRoot?:string;fetcher?:typeof fetch;auth?:BrowserAuth}){
  if(!oidc.trialAccess)throw new Error('Console requires a trial access connection');
  const app=new OpenAPIHono({defaultHook:(result,c)=>!result.success?c.json({error:'invalid_request'},400):undefined});
  app.use('*',async(c,next)=>{
    c.header('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    c.header('X-Content-Type-Options','nosniff');c.header('Referrer-Policy','no-referrer');c.header('Cache-Control','no-store');
    await next();
  });
  app.onError((error,c)=>error instanceof DomainError?c.json({error:error.code},error.status):error instanceof SyntaxError||error instanceof HTTPException&&error.status===400?c.json({error:'invalid_request'},400):c.json({error:'internal_error'},500));
  app.use('/v1/*',bodyLimit({maxSize:65536,onError:c=>c.json({error:'request_too_large'},413)}));
  registerAuth(app,auth,{ownerKeyLogin:false,oidc},fetcher,async identity=>{
    if(identity.issuer!==oidc.issuer||identity.subject!==oidc.bootstrapSubject)throw new DomainError('access_not_granted',403);
    return oidc.bootstrapSubject;
  });
  registerTrialAccess(app,auth,new TrialAccess(oidc,fetcher));
  app.get('/health/live',c=>c.json({status:'ok'}));
  if(webRoot){
    app.use('/assets/*',serveStatic({root:webRoot}));
    for(const path of ['/favicon.svg','/favicon.ico'])app.get(path,serveStatic({path:webRoot+path}));
    app.get('/',serveStatic({path:`${webRoot}/console.html`}));
  }
  return app;
}
