import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';

const source = readFileSync('apps/web/public/sw.js','utf8');
interface FetchEvent { request: {url: string; method: string; mode?: string}; respondWith: (value: Promise<Response>) => void }
function worker() {
  const listeners = new Map<string,(event: FetchEvent) => void>();
  const fetcher = vi.fn();
  const offline = new Response('Synthetic offline page');
  runInNewContext(source, {URL,Request,Response,fetch:fetcher,caches:{match:async()=>offline},self:{location:{origin:'https://example.invalid'},addEventListener:(name:string,callback:(event:FetchEvent)=>void)=>listeners.set(name,callback)}});
  return {listener:listeners.get('fetch')!,fetcher};
}
it('never intercepts private API, auth, attachment downloads, external origins or mutations', () => {
  const {listener,fetcher} = worker(); const respond = vi.fn();
  for (const path of ['/v1/attachments/123','/auth/session','/v1/rooms','/assets/app.js?token=synthetic','https://external.example.invalid/assets/app.js']) listener({request:{url:new URL(path,'https://example.invalid').href,method:'GET'},respondWith:respond});
  listener({request:{url:'https://example.invalid/assets/app.js',method:'POST'},respondWith:respond});
  expect(respond).not.toHaveBeenCalled(); expect(fetcher).not.toHaveBeenCalled();
});
it('shows only a public offline page when a navigation cannot reach the server', async () => {
  const {listener,fetcher} = worker(); fetcher.mockRejectedValue(new Error('Synthetic offline'));
  const response = new Promise<Response>(resolve => listener({request:{url:'https://example.invalid/',method:'GET',mode:'navigate'},respondWith:value=>void value.then(resolve)}));
  expect(await (await response).text()).toBe('Synthetic offline page');
});
it('ships the Synauta manifest and correctly sized install icons', () => {
  const manifest=JSON.parse(readFileSync('apps/web/public/manifest.webmanifest','utf8')) as {name:string;id:string;display:string;icons:{src:string;sizes:string}[]};
  expect(manifest).toMatchObject({name:'Synauta',id:'/',display:'standalone'});
  for(const icon of manifest.icons){ const png=readFileSync('apps/web/public'+icon.src); const [width,height]=icon.sizes.split('x').map(Number); expect(png.readUInt32BE(16)).toBe(width);expect(png.readUInt32BE(20)).toBe(height); }
});
