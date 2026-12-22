// SPDX-License-Identifier: AGPL-3.0-only
import {PassThrough} from 'node:stream';
import {expect, it, vi} from 'vitest';
import {chromium} from '../dist/broker/chromium.js';

function pipe() {
  const input = new PassThrough();
  const output = new PassThrough();
  const lost = vi.fn();
  const allowed = vi.fn(() => true);
  const adapter = chromium(input, output, allowed, lost);
  const commands: string[] = [];
  const state = {contexts: [] as string[], pages: [] as object[], wrongId: false, retain: false};
  output.on('data', (data: Buffer) => {
    const {id, method, params} = JSON.parse(data.toString().slice(0, -1));
    commands.push(method);
    let result = {};
    switch (method) {
      case 'Target.getBrowserContexts': result = {browserContextIds: state.contexts}; break;
      case 'Target.getTargets': result = {targetInfos: state.pages}; break;
      case 'Target.createBrowserContext':
        expect(params).toEqual({disposeOnDetach: true});
        state.contexts = ['synthetic'];
        result = {browserContextId: 'synthetic'};
        break;
      case 'Target.createTarget':
        expect(params.url.startsWith('data:text/html,')).toBe(true);
        state.pages = [{type: 'page', browserContextId: 'synthetic', targetId: 'tab', url: params.url, title: 'Synthetic'}];
        result = {targetId: 'tab'};
        break;
      case 'Target.activateTarget': expect(params).toEqual({targetId: 'tab'}); break;
      case 'Target.disposeBrowserContext':
        if (!state.retain) { state.contexts = []; state.pages = []; }
        break;
      default: throw Error('unexpected command');
    }
    const reply = JSON.stringify({id: state.wrongId ? id + 1 : id, result}) + '\0';
    input.write(reply.slice(0, 5));
    input.write(reply.slice(5));
  });
  return {state, adapter, lost, allowed, commands};
}
it('uses only the dedicated disposable context and confirms destruction', async () => {
  const {adapter, state, commands} = pipe();
  await adapter.fresh();
  expect(await adapter.run('title')).toBe('Synthetic');
  await adapter.run('activate');
  expect(commands).toContain('Target.activateTarget');
  await adapter.discard();
  expect(state.pages).toEqual([]);
  await adapter.fresh();
  state.retain = true;
  await expect(adapter.discard()).rejects.toThrow();
});
it('refuses preexisting or extra targets and contexts', async () => {
  const {state, adapter, commands} = pipe();
  state.contexts.push('unknown');
  await expect(adapter.fresh()).rejects.toThrow();
  expect(commands).not.toContain('Target.createBrowserContext');
  state.contexts = [];
  await adapter.fresh();
  state.pages.push({...state.pages[0], targetId: 'another'});
  await expect(adapter.verify()).rejects.toThrow();
});
it('closes the pipe on a mismatched reply or permission loss', async () => {
  for (const wrongId of [true, false]) {
    const {state, adapter, lost, allowed} = pipe();
    state.wrongId = wrongId;
    allowed.mockReturnValue(wrongId);
    await expect(adapter.fresh()).rejects.toThrow();
    expect(lost).toHaveBeenCalledOnce();
    await expect(adapter.fresh()).rejects.toThrow();
  }
});
