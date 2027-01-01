// SPDX-License-Identifier: AGPL-3.0-only
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import type { Inner } from '../../../../packages/acp/broker/src/lease.js';

export type Wire = {source: Readable; sink: Writable};

// This wrapper runs on the protected side. Export only the two wire
// descriptors to the forwarding adapter. Never pass it a process handle.
export async function endpoint() {
  const child = spawn('tools/inner/dist/session', [], {
    stdio:['pipe','pipe','ignore','pipe','pipe'], env:{}, timeout:660000
  });
  const input = child.stdio[3] as Writable;
  const lines = createInterface({input:child.stdio[4] as Readable})[Symbol.asyncIterator]();
  const close = () => { if (!child.killed) child.kill(); };
  for (const stream of [child.stdin!,child.stdout!,input,child.stdio[4]!]) stream.on('error', close);
  child.on('error', close);
  async function read() {
    const line = await lines.next();
    if (line.done) throw Error('endpoint closed');
    return line.value;
  }
  const fingerprint = await read();
  let used = false, verified = false, sent = false;
  const inner: Inner = {
    fingerprint,
    async prove(binding) {
      if (used || /[\r\n]/.test(binding)) throw Error('invalid proof');
      used = true;
      input.write(binding+'\n');
      return await read() === 'proved';
    },
    async foreground(nonce) {
      input.write(nonce+'\n');
      return read();
    },
    warning(reason) {
      input.write((reason ?? 'clear')+'\n');
      if (!sent) {
        sent = true;
        void read().then(value => {
          if (value !== 'verified') return close();
          verified = true;
        }, close);
      }
    },
    close
  };
  return {inner, wire:{source:child.stdout!,sink:child.stdin!}, verified:()=>verified,
    exited:()=>child.exitCode !== null || child.signalCode !== null};
}
