// SPDX-License-Identifier: AGPL-3.0-only
// Offline Playwright fixture. No requests leave the intercepted test origin.
const {chromium, webkit, devices} = require('playwright');
const {spawn} = require('node:child_process');
const {once} = require('node:events');
const {readFileSync} = require('node:fs');
const {gzipSync} = require('node:zlib');
const assert = require('node:assert/strict');

const origin = 'https://viewer.example.com';
const assets = new Map([
  ['/', Buffer.from('<!doctype html><meta name="viewport" content="width=device-width"><body><script src="page.js"></script>')],
  ['/page.js', readFileSync('viewer/page.js')],
  ['/worker.js', readFileSync('viewer/worker.js')],
  ['/wasm_exec.js', readFileSync('dist/wasm_exec.js')],
  ['/viewer.wasm', readFileSync('dist/viewer.wasm')],
]);
const sizes = [...assets.values()];
console.log('Bytes raw / gzip', sizes.reduce((n,b) => n+b.length,0),
  sizes.reduce((n,b) => n+gzipSync(b,{level:9}).length,0));

function inspect(chunks, pins) {
  const stream = Buffer.concat(chunks);
  for (const secret of [...pins, 'synthetic-', 'rgba-frame', 'viewer-input', 'room-A-lease-B']) {
    assert(!stream.includes(secret), 'unexpected cleartext');
  }
  let encrypted = false;
  for (let i=0; i<stream.length;) {
    const size = stream.readUInt16BE(i+3);
    assert(size && size <= 16640 && i+5+size <= stream.length);
    const kind = stream[i];
    if (kind === 23) encrypted = true;
    else assert(!encrypted && (kind === 22 || kind === 20));
    i += 5+size;
  }
  assert(encrypted);
}

async function run(engine, device, fault) {
  const browser = await engine.launch();
  const child = spawn('./dist/probe', [], {stdio:['pipe','pipe','ignore','pipe','pipe'], timeout:20000});
  const exit = once(child,'exit');
  try {
    const page = await browser.newPage({...devices[device], serviceWorkers:'block'});
    const problems = [];
    page.on('pageerror', () => problems.push('page'));
    page.on('console', () => problems.push('console'));
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      const file = url.pathname;
      if (url.origin !== origin || url.search || !assets.has(file)) {
        problems.push('request');
        return route.abort();
      }
      return route.fulfill({
        body: assets.get(file),
        contentType: file === '/' ? 'text/html' : file.endsWith('.js') ? 'text/javascript' : 'application/wasm',
        headers: {
          'cache-control': 'no-store',
          'cross-origin-opener-policy': 'same-origin',
          'content-security-policy': "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
        },
      });
    });
    const outbound = [], inbound = [];
    let modified = false, offset = 0;
    const control = [];
    child.stdio[4].on('data', b => control.push(b));
    const pinReady = once(child.stdio[4], 'end');
    let viewer;
    await page.exposeFunction('exchangePin', async bytes => {
      assert(!viewer && bytes.length === 32);
      viewer = Buffer.from(bytes);
      child.stdio[3].end(viewer);
      await pinReady;
      const broker = Buffer.concat(control);
      assert(broker.length === 32 && !broker.equals(viewer));
      if (fault === 'substitute') {
        broker[0] ^= 1;
        modified = true;
      }
      await page.evaluate(b => window.deliver('control', b), [...broker]);
    });
    await page.exposeFunction('forward', bytes => {
      const b = Buffer.from(bytes);
      outbound.push(b);
      child.stdin.write(b);
    });
    const relay = (async () => {
      for await (const data of child.stdout) {
        // Offset 8192 is well past the handshake, in the large synthetic frame.
        if (fault === 'tamper' && !modified && offset + data.length > 8192) {
          data[8192 - offset] ^= 1;
          modified = true;
        }
        offset += data.length;
        inbound.push(data);
        for (let i=0; i<data.length; i+=8192) {
          await page.evaluate(b => window.deliver('wire', b), [...data.subarray(i,i+8192)]);
        }
      }
    })();
    await page.goto(origin);
    await page.waitForFunction(() => ['passed','failed'].includes(document.body.textContent), null, {timeout:20000});
    assert.equal(await page.textContent('body'), fault ? 'failed' : 'passed');
    assert.equal(modified, Boolean(fault));
    if (fault) child.stdin.end();
    await relay;
    assert.equal((await exit)[0], fault ? 1 : 0);
    assert.deepEqual(problems, []);
    if (fault) {
      console.log(device, fault, 'rejected');
      return;
    }
    const pins = [viewer, Buffer.concat(control)];
    inspect(outbound, pins);
    inspect(inbound, pins);
    console.log(device, browser.version(), page.viewportSize(), 'passed');
  } finally {
    if (child.exitCode === null) child.kill();
    await browser.close();
  }
}
(async () => {
  await run(chromium,'Desktop Chrome');
  await run(chromium,'Pixel 7');
  await run(webkit,'iPhone 15');
  await run(chromium,'Pixel 7','substitute');
  await run(webkit,'iPhone 15','tamper');
})();
