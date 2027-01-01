// SPDX-License-Identifier: AGPL-3.0-only
const {chromium} = require('playwright');
const assert = require('node:assert/strict');

async function run({origin,cookie,keys,mode,success}) {
  const browser = await chromium.launch({args:['--ignore-certificate-errors-spki-list='+keys]});
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(7000);
    const context = page.context();
    const [name,value] = cookie.split('=');
    await context.addCookies([{name,value,url:origin,httpOnly:true,secure:true,sameSite:'Strict'}]);
    const issues = [];
    page.on('pageerror',()=>issues.push('page'));
    await context.route('**/*',route=>{
      const url=new URL(route.request().url());
      if (url.origin===origin && !url.search) return route.continue();
      issues.push('unexpected');
      return route.abort();
    });
    page.on('response',res=>{if(res.headers()['cache-control']!=='no-store') issues.push('cache');});
    if (mode==='revoke') {
      await page.setContent('<iframe src="'+origin+'"></iframe>');
      assert.equal(page.frames().length,2);
      assert.equal(await page.frames()[1].locator('button').count(),0);
    }
    const response = await page.goto(origin);
    assert.equal(response.headers()['x-frame-options'],'DENY');
    assert.equal(response.headers()['cross-origin-opener-policy'],'same-origin');
    assert.match(response.headers()['content-security-policy'],/frame-ancestors 'none'/);
    await page.waitForSelector('#open:enabled');
    assert.match(await page.textContent('p'),/<img/);
    assert.equal(await page.locator('img').count(),0);
    assert.equal(await page.evaluate(()=>new Promise(resolve=>{
      const s=document.createElement('script');
      s.onload=()=>resolve(false);
      addEventListener('securitypolicyviolation',e=>resolve(e.violatedDirective==='script-src-elem'),{once:true});
      s.src='https://example.org/untrusted.js';
      document.body.append(s);
    })),true);
    assert.equal(await page.evaluate(()=>window.opener===null),true);
    await page.click('#open');
    const wait = text => page.waitForFunction(text=>document.querySelector('output').textContent===text,text);
    if (success) {
      await wait('Synthetic exchange verified');
      if(mode==='warning') await page.waitForFunction(()=>document.querySelector('strong').textContent==='Idle timeout soon');
      process.send('verified');
      if(mode==='cancel') await page.click('#cancel');
      if(mode==='hide') await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
    }
    await wait('Stopped');
    assert.equal(await page.textContent('p'),'');
    assert.equal(await page.textContent('strong'),'');
    assert.equal(await page.evaluate(async()=>localStorage.length+sessionStorage.length+
      (await caches.keys()).length+(await indexedDB.databases()).length),0);
    assert.deepEqual(issues,[]);
  } finally {await browser.close();}
}
process.once('message',args=>run(args).then(()=>process.exit(0),err=>{
  // Never dump browser messages, requests, responses or arguments.
  console.error('Viewer check failed',err.name,err.stack.split('\n').find(l=>l.includes('browser.cjs'))?.match(/:\d+:\d+/)?.[0]);
  process.exit(1);
}));
