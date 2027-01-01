// SPDX-License-Identifier: AGPL-3.0-only
import {afterAll,beforeAll,it,expect} from 'vitest';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {applyMigrations} from '../../src/database.js';
import {RoomStore} from '../../src/store.js';
import {RunnerStore} from '../../src/runner-store.js';
import {createApp} from '../../src/app.js';
import {RunnerRegistered} from '@synauta/contracts';
import {testSoftware} from './software.js';
const url=process.env.TEST_DATABASE_URL;
if(!url || !/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname))throw new Error('Dedicated test database required');
const pool=new pg.Pool({connectionString:url});
beforeAll(()=>applyMigrations(pool));afterAll(()=>pool.end());
it('requires versioned registration and re-registration before admitting heartbeats or claims',async()=>{
  const owner=(await pool.query<{id:string}>("INSERT INTO owners(display_name,auth_identity) VALUES ('Version fixture',$1) RETURNING id",[randomUUID()])).rows[0]!.id;
  const store=new RoomStore(pool,owner),runners=new RunnerStore(store);
  const connection=await runners.create('Fixture computer');
  const id=connection.runner.id;
  const app=createApp({ownerToken:'a'.repeat(64),ready:async()=>{},store});
  const post=(path:string,body:unknown,token=connection.credential)=>app.request('/v1/'+path,{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(body)});
  const register=(software:unknown)=>post('runners/register',{protocol:'v1',instances:[],repositoryBindings:[],software});
  const beat=(software?:unknown)=>post('runners/'+id+'/heartbeat',{runnerId:id,leases:[],software});
  const refused=async(response:Response)=>{
    expect(response.status).toBe(409);
    const body=await response.json();
    expect(body).toMatchObject({error:'runner_unsupported',minimumVersion:'0.4.0',message:expect.stringContaining('synauta@0.4')});
    expect(JSON.stringify(body)).not.toContain('secret');
  };
  expect((await post('runners/register',{},'b'.repeat(64))).status).toBe(401);
  const bad=[undefined,null,{},{...testSoftware,protocol:{min:2,max:2}},...[undefined,null,42,'','0.4','0.4.01','0.4.2+a..b','secret/path','0.2.9','0.3.9','0.5.0','1.0.0'].map(version=>({...testSoftware,version}))];
  for(const report of bad)await refused(await register(report));
  for(const version of ['0.4.0','0.4.1','0.4.2','0.4.3','0.4.4','0.4.5','0.4.6','0.4.99']){
    const result=RunnerRegistered.parse(await (await register({...testSoftware,version})).json());
    expect(result.runner.software?.version).toBe(version);
    expect((await beat()).status).toBe(200);
    expect((await runners.list())[0]?.online).toBe(true);
  }
  for(const report of bad){
    expect((await register(testSoftware)).status).toBe(200);
    await refused(await register(report));
    await refused(await beat());
    await refused(await post('runs/claim',{runnerId:id,requestId:randomUUID()}));
    expect((await runners.list())[0]).toMatchObject({online:false,versionStatus:{status:'unsupported'}});
  }
  for(const report of bad.slice(1)){
    expect((await register(testSoftware)).status).toBe(200);
    await refused(await beat(report));
    await refused(await beat());
    await refused(await beat(testSoftware));
  }
  expect((await register(testSoftware)).status).toBe(200);
  expect((await runners.list())[0]?.versionStatus?.status).not.toBe('unsupported');
  expect(await new RunnerStore(new RoomStore(pool,randomUUID())).list()).toEqual([]);
});
