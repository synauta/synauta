// SPDX-License-Identifier: AGPL-3.0-only
'use strict';
async function start() {
  if (!self.isSecureContext || !self.crypto?.getRandomValues) throw new Error('unsupported');
  importScripts('wasm_exec.js');
  const go = new Go();
  const {instance} = await WebAssembly.instantiateStreaming(
    fetch('viewer.wasm', {cache: 'no-store', credentials: 'omit'}), go.importObject);
  await go.run(instance);
}
start().catch(() => postMessage({kind: 'failed'})).finally(() => self.close());
