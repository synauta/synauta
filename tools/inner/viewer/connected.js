// SPDX-License-Identifier: AGPL-3.0-only
// Dedicated synthetic test origin. No room script, opener or cross-window API.
'use strict';
(() => {
  const status = document.querySelector('output');
  const preview = document.querySelector('p');
  const open = document.querySelector('#open');
  const warning = document.querySelector('strong');
  const abort = new AbortController();
  let worker, control, relay, config, viewer, grant, confirmation, paired, authorized, verified;
  let until = Infinity;
  const foreground = () => !abort.signal.aborted && performance.now() < until &&
    document.visibilityState === 'visible' && document.hasFocus();
  const monitor = setInterval(() => { if (!foreground()) stop(); }, 100);
  function stop() {
    if (abort.signal.aborted) return;
    clearInterval(monitor);
    abort.abort();
    worker?.terminate();
    control?.close();
    relay?.close();
    config = viewer = grant = confirmation = worker = control = relay = null;
    open.disabled = true;
    warning.textContent = preview.textContent = '';
    status.textContent = 'Stopped';
  }
  for (const event of ['pagehide','blur','offline']) addEventListener(event, stop);
  for (const event of ['visibilitychange','freeze']) document.addEventListener(event, stop);
  document.querySelector('#cancel').onclick = stop;
  function check(value) { if (!value || !foreground()) throw Error(); }
  function show() {
    if (authorized && verified) status.textContent = 'Synthetic exchange verified';
  }
  async function post(path, value) {
    check(config);
    const result = await fetch('/control/'+path, {method:'POST', mode:'same-origin', redirect:'error',
      cache:'no-store', signal:abort.signal, body:JSON.stringify(value),
      headers:{'Content-Type':'application/json','X-Synauta-CSRF':config.csrf}});
    check(result.ok);
    return result.json();
  }
  function send(bytes) {
    check(relay.readyState === WebSocket.OPEN && !relay.extensions &&
      relay.bufferedAmount + bytes.length <= 524288);
    relay.send(bytes);
  }
  function connect(ticket) {
    check(!relay && /^[a-f0-9]{64}$/.test(ticket));
    relay = new WebSocket(config.relay + '/viewer');
    relay.binaryType = 'arraybuffer';
    relay.onerror = relay.onclose = stop;
    relay.onopen = () => {
      try { send(Uint8Array.fromHex(ticket)); } catch { stop(); }
    };
    relay.onmessage = ({data}) => {
      try {
        check(data instanceof ArrayBuffer && data.byteLength <= 16384);
        if (!paired) {
          check(!data.byteLength);
          paired = true;
          until = performance.now()+3000;
          worker.postMessage({kind:'control',data:new TextEncoder().encode(grant.binding)});
        } else {
          check(data.byteLength);
          worker.postMessage({kind:'wire', data:new Uint8Array(data)}, [data]);
        }
      } catch { stop(); }
    };
  }
  open.onclick = async e => {
    try {
      check(e.isTrusted && confirmation && !open.disabled);
      open.disabled = true;
      until = performance.now()+30000;
      grant = await post('open', {confirmation,action:'Open'});
      const binding = JSON.parse(grant.binding);
      check(binding.viewer === viewer && Object.entries(config.where).every(([k,v]) => binding[k] === v));
      control = new WebSocket('wss://'+location.host+'/control/viewer');
      control.onerror = control.onclose = stop;
      control.onopen = () => {
        if (!foreground() || control.extensions) return stop();
        control.send(JSON.stringify({...grant,viewer}));
      };
      control.onmessage = ({data}) => {
        try {
          const response = JSON.parse(data);
          if (response.relay) return connect(response.relay);
          check(paired && !authorized && response.lease === binding.lease);
          authorized = true;
          show();
        } catch { stop(); }
      };
    } catch { stop(); }
  };
  try {
    check(window.top === window && !window.opener && isSecureContext && !navigator.serviceWorker.controller);
    worker = new Worker('/worker.js');
    worker.onerror = worker.onmessageerror = stop;
    worker.onmessage = async ({data:{kind,data}}) => {
      try {
        check(data);
        if (kind === 'control') {
          check(!viewer);
          viewer = data.toHex();
          const response = await fetch('/bootstrap', {mode:'same-origin',cache:'no-store',redirect:'error',signal:abort.signal});
          check(response.ok);
          config = await response.json();
          const info = await post('preview', {where:config.where,viewer});
          check(info.confirmation);
          preview.textContent = [info.room,info.agent,info.computer,info.warning].join(' · ');
          confirmation = info.confirmation;
          open.disabled = false;
          return;
        }
        check(paired);
        switch (kind) {
          case 'wire': return send(data);
          case 'received': return send(new Uint8Array());
          case 'challenge':
            until = performance.now()+3000;
            return worker.postMessage({kind:'foreground',data});
          case 'verified': verified = true; return show();
          case 'warning': {
            const reason = new TextDecoder().decode(data);
            check(['idle','hard','clear'].includes(reason));
            warning.textContent = reason === 'clear' ? '' : reason === 'idle' ? 'Idle timeout soon' : 'Session ending soon';
            return;
          }
          default: stop();
        }
      } catch { stop(); }
    };
  } catch { stop(); }
})();
