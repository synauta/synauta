// SPDX-License-Identifier: AGPL-3.0-only
import { WebSocket } from 'ws';
import { afterEach, expect, it, vi } from 'vitest';
import { Direction } from '../../src/control/relay.js';

afterEach(()=>vi.useRealTimers());
function pending() {
  vi.useFakeTimers();
  const stop = vi.fn();
  const direction = new Direction(stop);
  const callbacks: (()=>void)[] = [];
  const socket = {readyState: WebSocket.OPEN, bufferedAmount: 0,
    send(_bytes: Buffer, _options: object, done: ()=>void) { callbacks.push(done); }};
  return {direction,stop,callbacks,socket,send(size = 16384) {
    direction.send(socket as unknown as WebSocket,Buffer.alloc(size));
  }};
}
it('holds 512 KiB until both write completion and ordered receipt, then refuses even one excess byte',()=>{
  const p = pending();
  for(let i=0;i<32;i++) p.send();
  expect(p.callbacks).toHaveLength(32);
  p.direction.ack();
  p.callbacks[0]!();
  p.send();
  p.direction.ack();
  expect(p.stop).not.toHaveBeenCalled();
  p.send(1);
  expect(p.stop).toHaveBeenCalledOnce();
  p.send(1);
  expect(p.callbacks).toHaveLength(33);
});
it('accepts a full 512 KiB burst while the socket still buffers every frame header',()=>{
  const p = pending();
  p.socket.bufferedAmount = 2;
  for(let i=0;i<32;i++) {
    p.send();
    p.socket.bufferedAmount += 16384+4;
  }
  expect(p.stop).not.toHaveBeenCalled();
  expect(p.callbacks).toHaveLength(32);
  p.send(1);
  expect(p.stop).toHaveBeenCalledOnce();
  expect(p.callbacks).toHaveLength(32);
});
it('refuses a chunk when the socket buffers more than the limit and its framing',()=>{
  const p = pending();
  p.socket.bufferedAmount = 524288+128*4+2-16384;
  p.send();
  expect(p.stop).not.toHaveBeenCalled();
  p.socket.bufferedAmount++;
  p.send();
  expect(p.stop).toHaveBeenCalledOnce();
  expect(p.callbacks).toHaveLength(1);
});
it.each(['write','receipt'])('stops at one second without %s even if a later write completes',kind=>{
  const p = pending();
  p.send();
  if(kind==='write') p.direction.ack();
  else p.callbacks[0]!();
  vi.advanceTimersByTime(999);
  p.send();
  p.callbacks[1]!();
  expect(p.stop).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(p.stop).toHaveBeenCalledOnce();
});
it('fails closed on unearned credit and on an offline peer without queuing',()=>{
  const a = pending(), b = pending();
  a.direction.ack();
  Object.assign(b.socket,{readyState:WebSocket.CLOSING});
  b.send();
  for (const p of [a,b]) {
    expect(p.stop).toHaveBeenCalledOnce();
    expect(p.callbacks).toHaveLength(0);
  }
});
