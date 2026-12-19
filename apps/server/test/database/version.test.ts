// SPDX-License-Identifier: AGPL-3.0-only
import {afterAll,beforeAll,it,expect} from 'vitest';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {applyMigrations} from '../../src/database.js';
import {RoomStore} from '../../src/store.js';
import {RunnerStore} from '../../src/runner-store.js';
import {createApp} from '../../src/app.js';
import {BUILD_INFO,RunnerRegister,RunnerRegistered} from '@synauta/contracts';
const url=process.env.TEST_DATABASE_URL;
if(!url || !/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname))throw new Error('Dedicated test database required');
const pool=new pg.Pool({connectionString:url});
beforeAll(()=>applyMigrations(pool));afterAll(()=>pool.end());
it('keeps legacy v1 responses valid, stores actual process telemetry, refuses unsupported registrations, and scopes inventory',async()=>{
  const owner=(await pool.query<{id:string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Version fixture',$1) RETURNING id",[randomUUID()])).rows[0]!.id;
  const store=new RoomStore(pool,owner),runners=new RunnerStore(store);
  const connection=await runners.create('Fixture computer');
  const legacy=RunnerRegister.parse({protocol:'v1',instances:[],repositoryBindings:[]});
  const oldResponse=await runners.register(connection.runner.id,legacy);
  expect(oldResponse.runner).not.toHaveProperty('software');expect(oldResponse).not.toHaveProperty('compatibility');
  expect((await runners.list())[0]?.software).toBeNull();
  const software={version:'0.3.0',commit:BUILD_INFO.commit,buildTime:BUILD_INFO.buildTime,host:'test-computer',protocol:{min:1,max:1},installMethod:'npm' as const};
  // Server 0.4.1 refuses connectors older than 0.3.0 and warns those older than 0.4.0 that 0.4.2 will refuse them.
  await expect(runners.register(connection.runner.id,{...legacy,software:{...software,version:'0.1.0'}})).rejects.toMatchObject({code:'runner_unsupported'});
  const warning=RunnerRegistered.parse(await runners.register(connection.runner.id,{...legacy,software}));
  expect(warning.compatibility?.status).toBe('update_available');expect(warning.compatibility?.message).toContain('0.4.2');
  // Merely installing a new package does not change the last running process.
  expect((await runners.list())[0]?.software?.version).toBe('0.3.0');
  await runners.control(connection.runner.id,{runnerId:connection.runner.id,leases:[],software:{...software,version:BUILD_INFO.version}});
  expect((await runners.list())[0]?.software?.version).toBe(BUILD_INFO.version);
  const app=createApp({ownerToken:'a'.repeat(64),ready:async()=>{},store});
  const response=await app.request('/v1/runners/register',{method:'POST',headers:{authorization:'Bearer '+connection.credential,'content-type':'application/json'},body:JSON.stringify({...legacy,software:{...software,version:'0.0.0-stage'}})});
  expect(response.status).toBe(409);expect(await response.json()).toMatchObject({error:'runner_unsupported',minimumVersion:'0.3.0',message:expect.stringContaining('npm install -g synauta@latest')});
  expect((await runners.list())[0]?.online).toBe(false);
  expect(await new RunnerStore(new RoomStore(pool,randomUUID())).list()).toEqual([]);
  await runners.register(connection.runner.id,legacy);
  expect((await runners.list())[0]?.software).toBeNull();
});
