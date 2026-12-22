// SPDX-License-Identifier: AGPL-3.0-only
// Negative baseline only. No Synauta services, real sites or user profiles.
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {createHash, X509Certificate} = require('node:crypto');
const {once} = require('node:events');
const {createServer} = require('node:https');
const {chromium} = require('playwright');

// The fixture owns its behavior and records only trusted event recipients.
const fixture = `<!doctype html>
<input id="first"><input id="second">
<button id="original" style="position:absolute;top:80px;left:20px;width:100px;height:40px">Test</button>
<script>
  document.querySelector('#first').focus();
  for (const type of ['input', 'click']) {
    document.addEventListener(type, event => {
      if (event.isTrusted) document.body.dataset.events =
        (document.body.dataset.events || '') + type + '/' + event.target.id;
    });
  }
  fetch('gate').then(response => response.text()).then(mode => {
    if (mode === 'focus') document.querySelector('#second').focus();
    if (mode === 'replace') {
      const button = document.querySelector('#original');
      const replacement = button.cloneNode(true);
      replacement.id = 'replacement';
      button.replaceWith(replacement);
    }
    fetch('done');
  });
</script>`;

async function trial(browser, mode, action, recipient) {
  const gate = Promise.withResolvers();
  const changed = Promise.withResolvers();
  const server = createServer(identity, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.url === '/gate') return gate.resolve(res);
    if (req.url === '/done') {
      changed.resolve();
      return res.end();
    }
    if (req.url !== '/') return res.writeHead(404).end();
    res.setHeader('Content-Type', 'text/html');
    res.end(fixture);
  });
  const page = await browser.newPage();
  try {
    server.listen(0, 'localhost');
    await once(server, 'listening');
    await page.goto('https://localhost:' + server.address().port + '/');
    const cdp = await page.context().newCDPSession(page);
    const frame = async () => {
      const {frameTree: {frame}} = await cdp.send('Page.getFrameTree');
      return [frame.id, frame.loaderId];
    };
    const root = async () => (await cdp.send('DOM.getDocument')).root;
    const query = async (nodeId, selector) => {
      const result = await cdp.send('DOM.querySelector', {nodeId, selector});
      assert.ok(result.nodeId, selector);
      return result.nodeId;
    };
    const xy = {x: 50, y: 95};
    const before = await frame();
    const document = await root();
    assert.equal(await query(document.nodeId, ':focus'), await query(document.nodeId, '#first'));
    const hit = await cdp.send('DOM.getNodeForLocation', xy);
    assert.equal(hit.nodeId, await query(document.nodeId, '#original'));

    // Force the interleaving without a timing guess or injected script.
    (await gate.promise).end(mode);
    await changed.promise;
    if (action === 'input') {
      await cdp.send('Input.insertText', {text: 'x'});
    } else {
      for (const type of ['mousePressed', 'mouseReleased']) {
        await cdp.send('Input.dispatchMouseEvent', {type, ...xy, button: 'left', clickCount: 1});
      }
    }
    assert.deepEqual(await frame(), before);
    const after = await root();
    assert.equal(after.backendNodeId, document.backendNodeId);
    const nodeId = await query(after.nodeId, 'body');
    const {attributes} = await cdp.send('DOM.getAttributes', {nodeId});
    assert.deepEqual(attributes, ['data-events', action + '/' + recipient]);
  } finally {
    server.close();
    server.closeAllConnections();
    await page.close();
  }
}

// Keep the ephemeral key in memory. Scope the certificate exception to this key.
const pem = execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes',
  '-subj', '/CN=localhost', '-days', '1', '-keyout', '-', '-out', '-'],
  {stdio: ['ignore', 'pipe', 'pipe']});
const identity = {key: pem, cert: pem};
const spki = new X509Certificate(pem).publicKey.export({type: 'spki', format: 'der'});
const pin = createHash('sha256').update(spki).digest('base64');

async function run() {
  const browser = await chromium.launch({args: ['--ignore-certificate-errors-spki-list=' + pin]});
  try {
    console.log('Chromium', browser.version());
    for (const scenario of [
      ['steady', 'input', 'first'], ['steady', 'click', 'original'],
      ['focus', 'input', 'second'], ['replace', 'click', 'replacement']
    ]) {
      for (let i = 0; i < 10; i++) await trial(browser, ...scenario);
      console.log(...scenario, '10/10');
    }
  } finally {
    await browser.close();
  }
}

const timeout = setTimeout(() => { throw Error('Fixture timed out'); }, 60000);
run().finally(() => clearTimeout(timeout));
