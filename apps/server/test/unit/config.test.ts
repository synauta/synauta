// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { databaseConfig, mcpEnabled, serverConfig } from '../../src/config.js';

const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, {recursive: true, force: true}))); });
it('fails closed for absent, unreadable and malformed credentials without revealing their values', async () => {
  expect(() => serverConfig({})).toThrow('Missing secret file configuration');
  expect(() => databaseConfig({DB_PASSWORD_FILE: 'missing-example-file'})).toThrow('Secret file unavailable or invalid');
  const dir = await mkdtemp(join(tmpdir(), 'synauta-config-')); dirs.push(dir);
  const file = join(dir, 'token');
  await writeFile(file, 'synthetic-confidential-value');
  expect(() => serverConfig({OWNER_TOKEN_FILE: file})).toThrow('Secret file unavailable or invalid');
  await writeFile(file, 'b'.repeat(64));
  expect(serverConfig({OWNER_TOKEN_FILE: file}).host).toBe('127.0.0.1');
  expect(() => serverConfig({OWNER_TOKEN_FILE: file, PORT: '0'})).toThrow('Invalid port');
});

it('has the MCP server on by default, with one switch that every way to start it passes on', async () => {
  for (const env of [{}, {SYNAUTA_MCP_ENABLED: ''}, {SYNAUTA_MCP_ENABLED: 'true'}]) expect(mcpEnabled(env)).toBe(true);
  for (const value of ['false', 'off', '0', 'no', 'False']) expect(mcpEnabled({SYNAUTA_MCP_ENABLED: value})).toBe(false);
  for (const file of ['compose.yaml', 'deploy/compose.yaml'])
    expect(await readFile(new URL(`../../../../${file}`, import.meta.url), 'utf8')).toContain('SYNAUTA_MCP_ENABLED: "${SYNAUTA_MCP_ENABLED:-true}"');
});

it('loads OAuth credentials only from a separate private file and fails closed for partial setup', async () => {
  const {loadLoginConfig} = await import('../../src/auth-config.js');
  expect(() => loadLoginConfig(undefined, 'https://rooms.example.invalid')).toThrow('Configure browser login');
  expect(loadLoginConfig(undefined, 'http://localhost')).toEqual({ownerKeyLogin: true});
  const dir = await mkdtemp(join(tmpdir(), 'synauta-auth-')); dirs.push(dir);
  const file = join(dir, 'auth.json');
  await writeFile(file, JSON.stringify({ownerKeyLogin:false}));
  expect(() => loadLoginConfig(file, 'https://rooms.example.invalid')).toThrow('Login configuration unavailable or invalid');
  await writeFile(file, JSON.stringify({github: {clientId: 'example-client', ownerId: '123', clientSecretFile: 'github-secret'}}));
  expect(() => loadLoginConfig(file, 'https://rooms.example.invalid')).toThrow('Login configuration unavailable or invalid');
  await writeFile(join(dir, 'github-secret'), 'synthetic-secret-for-tests');
  expect(loadLoginConfig(file, 'https://rooms.example.invalid')).toMatchObject({ownerKeyLogin: false, github: {ownerId: '123'}});
  await writeFile(file, JSON.stringify({github: {clientId: 'example', ownerId: 'username-not-id', clientSecretFile: 'github-secret'}}));
  expect(() => loadLoginConfig(file, 'https://rooms.example.invalid')).toThrow('Login configuration unavailable or invalid');
});

it('keeps trial administration optional and requires a separate service credential and matching realm',async()=>{
  const {loadLoginConfig}=await import('../../src/auth-config.js');
  const dir=await mkdtemp(join(tmpdir(),'synauta-trial-config-'));dirs.push(dir);
  const file=join(dir,'auth.json');
  await writeFile(join(dir,'client-secret'),'synthetic-oidc-client-secret');
  await writeFile(join(dir,'service-secret'),'synthetic-service-client-secret');
  const oidc={issuer:'https://auth.example.invalid/realms/synauta',clientId:'synauta-web',clientSecretFile:'client-secret',bootstrapSubject:'verified-owner-subject'};
  const trialAccess={serverUrl:'https://identity.example.invalid',realm:'synauta',serviceClientId:'synauta-trial-access',serviceClientSecretFile:'service-secret',targetClientUuid:'00000000-0000-4000-8000-000000000001'};
  const load=async(patch:Record<string,unknown>)=>{await writeFile(file,JSON.stringify({oidc:{...oidc,trialAccess:{...trialAccess,...patch}}}));return()=>loadLoginConfig(file,'https://rooms.example.invalid');};
  expect((await load({}))().oidc?.trialAccess).toMatchObject({serviceClientSecret:'synthetic-service-client-secret'});
  for(const patch of [{realm:'other'},{serverUrl:'http://identity.example.invalid'},{serverUrl:'https://identity.example.invalid/admin'},{serverUrl:'https://user:secret@identity.example.invalid'},{serviceClientId:'synauta-web'},{serviceClientSecretFile:'missing'},{targetClientUuid:'not-a-uuid'}])expect(await load(patch)).toThrow('Login configuration unavailable or invalid');
  const config=(await load({serverUrl:'http://identity.example.invalid',allowInsecureHttp:true}))();
  expect(config.oidc?.trialAccess?.serverUrl).toBe('http://identity.example.invalid');
  expect(config.oidc?.trialAccess).not.toHaveProperty('serviceClientSecretFile');
  expect(config.oidc?.trialAccess).not.toHaveProperty('allowInsecureHttp');
});

it('validates OIDC configuration and reads the application secret separately from provider credentials', async () => {
  const {loadLoginConfig} = await import('../../src/auth-config.js');
  const dir = await mkdtemp(join(tmpdir(), 'synauta-oidc-config-')); dirs.push(dir);
  const file = join(dir, 'auth.json');
  await writeFile(join(dir, 'client-secret'), 'synthetic-oidc-client-secret');
  const oidc = {issuer: 'https://auth.example.invalid/realms/synauta', clientId: 'synauta-web', clientSecretFile: 'client-secret', bootstrapSubject: 'verified-owner-subject'};
  await writeFile(file, JSON.stringify({oidc}));
  expect(loadLoginConfig(file, 'https://rooms.example.invalid')).toMatchObject({ownerKeyLogin: false, oidc: {issuer: oidc.issuer, accessRole: 'synauta-user', maxWorkspaces: 100}});
  const accountUrl = oidc.issuer + '/account/account-security/linked-accounts';
  await writeFile(file, JSON.stringify({oidc: {...oidc, accountUrl}}));
  expect(loadLoginConfig(file, 'https://rooms.example.invalid').oidc?.accountUrl).toBe(accountUrl);
  for (const accountUrl of ['javascript:alert(1)', 'http://auth.example.invalid/account', 'https://secret@auth.example.invalid/account']) {
    await writeFile(file, JSON.stringify({oidc: {...oidc, accountUrl}}));
    expect(() => loadLoginConfig(file, 'https://rooms.example.invalid')).toThrow('Login configuration unavailable or invalid');
  }
  for (const patch of [{issuer: 'http://auth.example.invalid'}, {issuer: oidc.issuer + '/'}, {issuer: oidc.issuer + '?x=1'}, {bootstrapSubject: ''}, {clientSecretFile: 'absent'}, {maxWorkspaces: 1001}]) {
    await writeFile(file, JSON.stringify({oidc: {...oidc, ...patch}}));
    expect(() => loadLoginConfig(file, 'https://rooms.example.invalid')).toThrow('Login configuration unavailable or invalid');
  }
  await writeFile(file, JSON.stringify({oidc, github: {clientId: 'example', ownerId: '123', clientSecretFile: 'client-secret'}}));
  expect(() => loadLoginConfig(file, 'https://rooms.example.invalid')).toThrow('Login configuration unavailable or invalid');
});
