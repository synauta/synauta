// SPDX-License-Identifier: AGPL-3.0-only
import {afterEach,expect,it,vi} from 'vitest';
import {RoomWatch,STREAMS_PER_WORKSPACE,admittedStreams} from '../../src/room-watch.js';

afterEach(()=>vi.useRealTimers());

it('polls a watched room once for every open page',async()=>{
  vi.useFakeTimers();
  let loads=0;const watch=new RoomWatch(async()=>({state:String(++loads>2?'changed':'same'),latestSeq:1}),1000);
  const seen:string[][]=[[],[],[]];
  const stops=seen.map(list=>watch.subscribe('room',snapshot=>list.push(snapshot.state)));
  await vi.advanceTimersByTimeAsync(3500);
  expect(loads).toBe(4);
  for(const list of seen)expect(list).toEqual(['same','changed']);
  for(const stop of stops)stop();
  await vi.advanceTimersByTimeAsync(5000);
  expect(loads).toBe(4);
});

it('refuses a stream beyond the workspace limit without closing open ones',()=>{
  const watch=new RoomWatch(async()=>({state:'',latestSeq:0}));
  const before=admittedStreams();const releases:(()=>void)[]=[];
  for(let i=0;i<STREAMS_PER_WORKSPACE;i++){const release=watch.admit();expect(release).not.toBeNull();releases.push(release!);}
  expect(watch.admit()).toBeNull();
  expect(admittedStreams()-before).toBe(STREAMS_PER_WORKSPACE);
  releases.pop()!();expect(watch.admit()).not.toBeNull();
  for(const release of releases){release();release();}
  expect(admittedStreams()).toBe(before+1);
});
