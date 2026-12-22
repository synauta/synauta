// SPDX-License-Identifier: AGPL-3.0-only
import type {Readable, Writable} from 'node:stream';
import {z} from 'zod';
import type {Adapter} from './profile.js';

const fixture = 'data:text/html,%3Ctitle%3ESynthetic%3C/title%3E%3Cp%3EBroker%20test%3C/p%3E';
const id = z.string().min(1).max(128);
const response = z.object({id: z.number().int(), result: z.record(z.string(), z.unknown())});
const contexts = z.object({browserContextIds: z.array(id)});
const targets = z.object({targetInfos: z.array(z.object({
  type: z.string(), browserContextId: id, targetId: id, url: z.string(), title: z.string()
}))});

// Chromium remote-debugging-pipe. Never open a TCP port or take a URL.
// No raw protocol methods, event subscriptions or browser IDs escape.
export function chromium(input: Readable, output: Writable, allowed: () => boolean, lost: () => void): Adapter {
  let serial = 0;
  let dead = false;
  let buffer = Buffer.alloc(0);
  let pending: {resolve(value: unknown): void; reject(error: Error): void; timer: NodeJS.Timeout} | undefined;
  let context: string | undefined;
  let target: string | undefined;
  function fail() {
    if (dead) return;
    dead = true;
    buffer = Buffer.alloc(0);
    if (pending) {
      clearTimeout(pending.timer);
      pending.reject(Error('adapter unavailable'));
      pending = undefined;
    }
    lost();
    input.destroy();
    output.destroy();
  }
  input.on('error', fail).on('end', fail).on('close', fail);
  output.on('error', fail).on('close', fail);
  input.on('data', (chunk: Buffer) => {
    try {
      if (dead || !pending || buffer.length + chunk.length > 65536) return fail();
      buffer = Buffer.concat([buffer, chunk]);
      const end = buffer.indexOf(0);
      if (end < 0) return;
      if (end !== buffer.length - 1) return fail();
      const message = response.parse(JSON.parse(buffer.toString('utf8', 0, end)));
      if (message.id !== serial || !allowed()) return fail();
      buffer = Buffer.alloc(0);
      clearTimeout(pending.timer);
      pending.resolve(message.result);
      pending = undefined;
    } catch { fail(); }
  });
  async function send(method: string, params = {}) {
    if (dead || pending || !allowed()) { fail(); throw Error('adapter unavailable'); }
    return new Promise<unknown>((resolve, reject) => {
      pending = {resolve, reject, timer: setTimeout(fail, 2000)};
      try { output.write(JSON.stringify({id: ++serial, method, params}) + '\0'); }
      catch { fail(); }
    });
  }
  async function inspect() {
    const {browserContextIds} = contexts.parse(await send('Target.getBrowserContexts'));
    const {targetInfos} = targets.parse(await send('Target.getTargets'));
    if (!context && !target && !browserContextIds.length && !targetInfos.length) return;
    const page = targetInfos[0];
    if (!context || !target || browserContextIds.length !== 1 || browserContextIds[0] !== context ||
        targetInfos.length !== 1 || page?.browserContextId !== context || page.targetId !== target ||
        page.type !== 'page' || page.url !== fixture || page.title !== 'Synthetic') throw Error('unverified context');
    return page;
  }
  async function verify() {
    if (!await inspect()) throw Error('no context');
  }
  return {
    async fresh() {
      if (context || target || await inspect()) throw Error('context already exists');
      context = z.object({browserContextId: id}).parse(
        await send('Target.createBrowserContext', {disposeOnDetach: true})).browserContextId;
      target = z.object({targetId: id}).parse(
        await send('Target.createTarget', {browserContextId: context, url: fixture})).targetId;
      // Target creation can acknowledge before navigation commits.
      for (let attempt = 0; attempt < 20; attempt++) {
        const {targetInfos} = targets.parse(await send('Target.getTargets'));
        const page = targetInfos[0];
        if (targetInfos.length !== 1 || page?.targetId !== target || page.browserContextId !== context ||
            !['', 'about:blank', fixture].includes(page.url)) throw Error('unexpected navigation');
        if (page.title === 'Synthetic' && page.url === fixture) return verify();
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      throw Error('fixture unavailable');
    },
    verify,
    async run(operation) {
      const page = await inspect();
      if (!page) throw Error('no context');
      if (operation === 'activate') {
        await send('Target.activateTarget', {targetId: page.targetId});
        return 'activated';
      }
      return page.title;
    },
    async discard() {
      await verify();
      await send('Target.disposeBrowserContext', {browserContextId: context});
      context = undefined;
      target = undefined;
      await inspect();
    }
  };
}
