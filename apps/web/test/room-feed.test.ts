// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '@synauta/contracts';
import { roomFeed } from '../src/room-feed.js';
import { api } from '../src/api.js';

vi.mock('../src/api.js',()=>({api:vi.fn(),ApiError:class extends Error {constructor(readonly status:number){super();}}}));
class Source extends EventTarget {
  static instances:Source[]=[];
  closed=false;
  onerror:(()=>void)|null=null;
  constructor(readonly url:string){super();Source.instances.push(this);}
  close(){this.closed=true;}
  send(event:string,data:unknown={}){this.dispatchEvent(new MessageEvent(event,{data:JSON.stringify(data)}));}
}
let browser:EventTarget, documentState:EventTarget & {visibilityState:string};
const message=(seq:number)=>({id:`message-${seq}`,seq} as Message);
const page=(messages:Message[],hasMore=false)=>({messages,nextAfterSeq:messages.at(-1)?.seq ?? 0,hasMore});
beforeEach(()=>{
  vi.useFakeTimers();vi.clearAllMocks();Source.instances=[];
  browser=Object.assign(new EventTarget(),{setInterval,clearInterval});
  documentState=Object.assign(new EventTarget(),{visibilityState:'visible'});
  vi.stubGlobal('window',browser);vi.stubGlobal('document',documentState);vi.stubGlobal('EventSource',Source);
  vi.mocked(api).mockResolvedValue(page([]));
});
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();});
// The feed first loads the latest page, then opens the stream; tests start after that.
async function start(){const handlers={messages:vi.fn(),state:vi.fn(),draft:vi.fn(),connection:vi.fn(),unauthorized:vi.fn(),earlier:vi.fn()};const feed=roomFeed('synthetic-room',handlers);await vi.advanceTimersByTimeAsync(0);vi.mocked(api).mockClear();handlers.messages.mockClear();return {handlers,feed};}
describe('room history recovery',()=>{
  it('fetches persisted task replies without a reload when an open SSE stream silently stalls',async()=>{
    const {handlers,feed}=await start();const source=Source.instances[0]!;
    source.send('connected');source.send('messages',[message(1)]);
    vi.mocked(api).mockResolvedValueOnce(page([message(2)]));
    await vi.advanceTimersByTimeAsync(15000);
    expect(api).toHaveBeenCalledWith('/v1/rooms/synthetic-room/messages?after=1&limit=200');
    expect(handlers.messages).toHaveBeenLastCalledWith([message(2)]);
    await vi.advanceTimersByTimeAsync(15000);
    expect(source.closed).toBe(true);expect(Source.instances.at(-1)?.url).toMatch(/after=2$/);
    source.send('state',{stale:true});expect(handlers.state).not.toHaveBeenCalled();feed.close();
  });
  it('recovers on visibility, network restoration and task-panel close, and ignores results after room changes',async()=>{
    const {handlers,feed}=await start();
    documentState.visibilityState='hidden';await vi.advanceTimersByTimeAsync(15000);expect(api).not.toHaveBeenCalled();
    documentState.visibilityState='visible';documentState.dispatchEvent(new Event('visibilitychange'));await Promise.resolve();
    expect(api).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(0);browser.dispatchEvent(new Event('online'));await vi.advanceTimersByTimeAsync(0);
    expect(api).toHaveBeenCalledTimes(2);
    let resolve!:(value:unknown)=>void;vi.mocked(api).mockReturnValueOnce(new Promise(done=>{resolve=done;}));
    feed.refresh();expect(api).toHaveBeenCalledTimes(3);feed.close();const count=handlers.messages.mock.calls.length;
    resolve(page([message(9)]));await vi.advanceTimersByTimeAsync(30000);
    expect(handlers.messages).toHaveBeenCalledTimes(count);expect(Source.instances.every(s=>s.closed)).toBe(true);
    browser.dispatchEvent(new Event('online'));expect(api).toHaveBeenCalledTimes(3);
  });
  it('opens at the latest page and loads earlier pages on request',async()=>{
    vi.mocked(api).mockResolvedValueOnce(page([message(101),message(102)],true));
    const handlers={messages:vi.fn(),state:vi.fn(),draft:vi.fn(),connection:vi.fn(),unauthorized:vi.fn(),earlier:vi.fn()};
    const feed=roomFeed('synthetic-room',handlers);await vi.advanceTimersByTimeAsync(0);
    expect(api).toHaveBeenCalledWith('/v1/rooms/synthetic-room/messages?before=2147483647&limit=100');
    expect(Source.instances.at(-1)?.url).toMatch(/after=102$/);expect(handlers.earlier).toHaveBeenLastCalledWith(true);
    vi.mocked(api).mockResolvedValueOnce(page([message(100)],false));await feed.earlier();
    expect(api).toHaveBeenLastCalledWith('/v1/rooms/synthetic-room/messages?before=101&limit=100');expect(handlers.earlier).toHaveBeenLastCalledWith(false);
    await feed.earlier();expect(api).toHaveBeenCalledTimes(2);feed.close();
  });
  it('follows persisted history pages and resumes SSE from the recovered cursor',async()=>{
    const {handlers,feed}=await start();vi.mocked(api).mockResolvedValueOnce(page([message(1)],true)).mockResolvedValueOnce(page([message(2)]));
    feed.refresh();await vi.advanceTimersByTimeAsync(0);
    expect(api).toHaveBeenNthCalledWith(2,'/v1/rooms/synthetic-room/messages?after=1&limit=200');
    expect(handlers.messages.mock.calls).toEqual([[[message(1)]],[[message(2)]]]);
    feed.refresh();expect(Source.instances.at(-1)?.url).toMatch(/after=2$/);feed.close();
  });
});
