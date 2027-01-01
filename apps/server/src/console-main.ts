// SPDX-License-Identifier: AGPL-3.0-only
import {serve} from '@hono/node-server';
import {loadLoginConfig} from './auth-config.js';
import {createConsole} from './console-app.js';

try{
  const origin=process.env.CONSOLE_ORIGIN;
  const port=Number(process.env.PORT??18791);
  if(!origin||!Number.isInteger(port)||port<1||port>65535)throw new Error('Invalid console configuration');
  const config=loadLoginConfig(process.env.CONSOLE_AUTH_CONFIG_FILE,origin);
  if(!config.oidc||config.ownerKeyLogin)throw new Error('Console requires brokered operator login');
  const app=createConsole({origin,oidc:config.oidc,webRoot:process.env.WEB_ROOT??'web'});
  const server=serve({fetch:app.fetch,port,hostname:process.env.HOST??'127.0.0.1'},()=>console.info('Synauta platform console listening'));
  let closing=false;
  const stop=()=>{if(closing)return;closing=true;const timer=setTimeout(()=>process.exit(1),10000).unref();server.close(()=>{clearTimeout(timer);process.exit(0);});};
  process.once('SIGINT',stop);process.once('SIGTERM',stop);
  server.on('error',()=>{console.error('Console server failed');stop();});
}catch{
  console.error('Console startup failed; check private configuration and secret files');
  process.exitCode=1;
}
