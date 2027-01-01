// SPDX-License-Identifier: AGPL-3.0-only
import {testSoftware} from './software.js';
import {randomUUID} from 'node:crypto';
import {afterAll,beforeAll,beforeEach,expect,it} from 'vitest';
import pg from 'pg';
import {CompletePost,roomTemplate,type Feature} from '@synauta/contracts';
import {applyMigrations} from '../../src/database.js';
import {RoomStore} from '../../src/store.js';
import {RunnerStore} from '../../src/runner-store.js';
import {chatCapabilities} from './fixtures.js';

const url=process.env.TEST_DATABASE_URL;
if(!url||!/^\/synauta_test[a-z0-9_]*$/.test(new URL(url).pathname))throw new Error('Dedicated test database required');
const pool=new pg.Pool({connectionString:url,max:6});
let store:RoomStore;
beforeAll(()=>applyMigrations(pool));afterAll(()=>pool.end());
beforeEach(async()=>{const owner=(await pool.query("INSERT INTO owners(display_name,auth_identity) VALUES ('Room rules fixture',$1) RETURNING id",[randomUUID()])).rows[0];store=new RoomStore(pool,owner.id);});

async function turnContext(roomId:string,features:Feature[]){
  const runners=new RunnerStore(store),id=(await runners.create('Fixture')).runner.id;
  const model=await store.createModel({name:'Fixture agent',providerRef:'external',model:'fixture',executionTarget:`runner:${id}`});
  await runners.register(id,{protocol:'v1', software:testSoftware,features,instances:[{id:model.id,capabilities:chatCapabilities}],repositoryBindings:[]} as never);
  const handle='agent'+randomUUID().slice(0,6);
  await store.addParticipant(roomId,{modelId:model.id,handle,displayName:'Agent',position:0});
  await store.postMessage(roomId,`@${handle} Status?`,randomUUID());
  const work=(await runners.claim(id,randomUUID())).work!;
  await runners.complete(id,CompletePost.parse({runId:work.lease.runId,fencingToken:work.lease.fencingToken,status:'succeeded',text:'Done',nativeSession:null,resumed:false,usage:null}));
  return work.context;
}

it('records the template the rules started from, and changes or clears it with the rules',async()=>{
  const room=await store.createRoom({title:'Software work',rules:roomTemplate('software').rules,rulesTemplate:'software'});
  expect(room.rulesTemplate).toBe('software');
  await store.updateRoom(room.id,{rules:roomTemplate('software').rules+'\n- Brief the owner.'});
  expect((await store.getRoom(room.id)).rulesTemplate).toBe('software');
  await store.updateRoom(room.id,{rules:roomTemplate('general').rules,rulesTemplate:'general'});
  expect((await store.getRoom(room.id)).rulesTemplate).toBe('general');
  await store.updateRoom(room.id,{rules:'',rulesTemplate:null});
  expect((await store.getRoom(room.id)).rulesTemplate).toBeNull();
  expect((await store.createRoom({title:'No template'})).rulesTemplate).toBeNull();
});

it('creates rooms from a template or without rules, and changes the rules later',async()=>{
  const general=await store.createRoom({title:'General work',rules:roomTemplate('general').rules});
  expect(general.rules).toBe(roomTemplate('general').rules);
  const software=await store.createRoom({title:'Software work',rules:roomTemplate('software').rules});
  expect((await store.getRoom(software.id)).rules).toContain('## Contribution rules');
  expect((await store.createRoom({title:'No rules'})).rules).toBe('');
  await store.updateRoom(general.id,{rules:'Reply in plain language.'});
  expect((await store.getRoom(general.id)).rules).toBe('Reply in plain language.');
  await store.updateRoom(general.id,{title:'Renamed'});
  expect((await store.getRoom(general.id)).rules).toBe('Reply in plain language.');
});

it('passes the rules to connectors that announced room rules, and only when there are rules',async()=>{
  const room=await store.createRoom({title:'Rules room',mode:'human_only',rules:roomTemplate('software').rules});
  expect((await turnContext(room.id,['execution-timing','room-rules'])).rules).toBe(roomTemplate('software').rules);
  expect(await turnContext(room.id,['execution-timing'])).not.toHaveProperty('rules');
  await store.updateRoom(room.id,{rules:''});
  expect(await turnContext(room.id,['execution-timing','room-rules'])).not.toHaveProperty('rules');
});

it('keeps the rules and the trigger in a long conversation with a small input limit',async()=>{
  const room=await store.createRoom({title:'Long rules room',rules:roomTemplate('software').rules,limits:{maxInputTokens:8192}});
  for(let i=0;i<99;i++)await store.postMessage(room.id,`Note ${i} `+'x'.repeat(900),randomUUID());
  const context=await turnContext(room.id,['execution-timing','room-rules']);
  expect(context.rules).toBe(roomTemplate('software').rules);
  expect(context.messages.at(-1)?.body).toMatch(/Status\?$/);
  expect(context.summary).not.toBeNull();
  expect(Buffer.byteLength(JSON.stringify(context))).toBeLessThanOrEqual(8192-2048);
});
