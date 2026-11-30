import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import { BrowserAuth } from '../../src/browser-auth.js';
import { parseReplyRequests } from '../../src/chains.js';
import { SecretRedactor } from '../../src/model-stream.js';
import { OpenAICompatibleAdapter } from '../../src/model-adapter.js';
import { buildContext } from '../../src/context.js';
import { RoomLimits } from '@synauta/contracts';
import type { Message, RunEvent } from '@synauta/contracts';
import type { z } from '@hono/zod-openapi';

const token = 'a'.repeat(64);
describe('browser authentication', () => {
  it('uses HttpOnly sessions and requires both exact origin and CSRF for browser mutations', async () => {
    const app = createApp({ownerToken: token, ready: async () => undefined, publicOrigin: 'http://localhost'});
    const login = await app.request('/auth/login', {method: 'POST', headers: {origin: 'http://localhost', 'content-type': 'application/json'}, body: JSON.stringify({token})});
    expect(login.status).toBe(200);
    const cookie = login.headers.get('set-cookie')!;
    expect(cookie).toContain('HttpOnly'); expect(cookie).toContain('SameSite=Strict'); expect(cookie).not.toContain(token);
    const session = await login.json() as {csrf: string};
    expect((await app.request('/v1/status', {headers: {cookie}})).status).toBe(200);
    expect((await app.request('/v1/status', {headers: {cookie, origin: 'https://evil.example.invalid'}})).status).toBe(403);
    for (const headers of [{cookie}, {cookie, origin: 'http://localhost'}, {cookie, origin: 'https://evil.example.invalid', 'x-synauta-csrf': session.csrf}]) {
      expect((await app.request('/auth/logout', {method: 'POST', headers})).status).toBe(403);
    }
    const logout = await app.request('/auth/logout', {method: 'POST', headers: {cookie, origin: 'http://localhost', 'x-synauta-csrf': session.csrf}});
    expect(logout.status).toBe(200); expect(logout.headers.get('set-cookie')).toContain('Max-Age=0');
  });
  it('rejects tampered/expired cookies and insecure remote origins', () => {
    expect(() => new BrowserAuth(token, 'http://remote.example.invalid')).toThrow('HTTPS required');
    const auth = new BrowserAuth(token, 'https://rooms.example.invalid');
    const login = auth.login(new Request('https://rooms.example.invalid/auth/login', {headers: {origin: 'https://rooms.example.invalid'}}), token);
    if (typeof login === 'string') throw new Error('Login failed');
    expect(login.cookie).toContain('; Secure');
    const request = new Request('https://rooms.example.invalid/v1/status', {headers: {cookie: login.cookie}});
    expect(auth.session(request)).not.toBeNull();
    expect(auth.session(new Request(request, {headers: {cookie: login.cookie.replace('synauta_session=', 'synauta_session=x')}}))).toBeNull();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(login.session.exp + 1);
    try { expect(auth.session(request)).toBeNull(); } finally { clock.mockRestore(); }
  });
  it('bounds incorrect logins and does not issue cookies for cross-origin login', () => {
    const auth = new BrowserAuth(token, 'http://localhost');
    const req = new Request('http://localhost/auth/login', {headers: {origin: 'http://localhost'}});
    expect(auth.login(new Request('http://localhost/auth/login'), token)).toBe('forbidden');
    for (let n = 0; n < 10; n++) expect(auth.login(req, 'wrong')).toBe('unauthorized');
    expect(auth.login(req, 'wrong')).toBe('rate_limited');
  });
});
describe('bounded structured reply actions', () => {
  const block = '```json\n{"type":"request_reply","target":"beta","reason":"Review the proposed boundary"}\n```';
  it('only accepts explicit top-level action blocks with one valid target', () => {
    expect(parseReplyRequests(`A recommendation.\n${block}`)).toEqual([{type:'request_reply',target:'beta',reason:'Review the proposed boundary'}]);
    for (const text of ['@beta please respond', block.replaceAll('\n', '\n> ').replace('```json', '> ```json'), '    ' + block.replaceAll('\n', '\n    '), block.replace('"beta"','"all"'), block.replace('"reason":','"extra":true,"reason":'), '```markdown\n' + block + '\n```']) expect(parseReplyRequests(text)).toEqual([]);
  });
  it('bounds output action count', () => { expect(parseReplyRequests(Array.from({length:30}, () => block).join('\n'))).toHaveLength(16); });
});
describe('streaming provider boundary', () => {
  const id = '11111111-1111-4111-8111-111111111111';
  const message: Message = {id,roomId:id,seq:1,authorKind:'human',author:'Owner',body:'Synthetic prompt',replyTo:null,runId:null,late:false,attachments:[],createdAt:'2026-11-30T00:00:00Z'};
  const context = buildContext('Example', 1, [message], message, RoomLimits.parse({}));
  const input = {runId:id,roomId:id,participantId:id,idempotencyKey:id,context:{fromSeq:1,uptoSeq:1},messages:[],maxOutputTokens:100,repositoryBindingId:null};
  it('redacts credentials even when provider chunks split every possible position', () => {
    const secret = 'synthetic-private-key';
    for (let split = 1; split < secret.length; split++) {
      const redactor = new SecretRedactor(secret);
      const result = redactor.push('Before ' + secret.slice(0, split)) + redactor.push(secret.slice(split) + ' after') + redactor.push('', true);
      expect(result).toBe('Before [redacted] after');
    }
  });
  it('streams safe text and usage before finalizing; only collaborative mode emits actions', async () => {
    const answer = 'A synthetic-key reply.\n```json\n{"type":"request_reply","target":"beta","reason":"Review it"}\n```';
    for (const collaborative of [false,true]) {
      const frames = [answer.slice(0,6),answer.slice(6,12),answer.slice(12)].map(content => `data: ${JSON.stringify({choices:[{delta:{content}}]})}\r\n\r\n`).join('') + 'data: {"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":20,"cost":0.01}}\n\ndata: [DONE]\n\n';
      const bytes = new TextEncoder().encode(frames);
      const stream = new ReadableStream<Uint8Array>({start(controller) { for (let at=0;at<bytes.length;at+=7) controller.enqueue(bytes.slice(at,at+7)); controller.close(); }});
      const adapter = new OpenAICompatibleAdapter({baseUrl:'https://example.invalid/v1',apiKey:'synthetic-key',tokenParameter:'max_tokens'},'test','alpha',context,async () => new Response(stream,{headers:{'content-type':'text/event-stream'}}),collaborative);
      const events: z.infer<typeof RunEvent>[] = [];
      for await (const event of adapter.run(input,new AbortController().signal)) events.push(event);
      expect(JSON.stringify(events)).not.toContain('synthetic-key');
      expect(events.filter(e => e.type === 'delta').map(e => e.text).join('')).toBe(answer.replace('synthetic-key','[redacted]'));
      expect(events.filter(e => e.type === 'request_reply')).toHaveLength(collaborative ? 1 : 0);
      expect(events.some(e => e.type === 'usage' && e.usage.costUsd === 0.01)).toBe(true);
      expect(events.at(-1)?.type).toBe('final');
    }
  });
  it('rejects a truncated provider stream instead of committing a partial success', async () => {
    const adapter = new OpenAICompatibleAdapter({baseUrl:'https://example.invalid/v1',apiKey:undefined,tokenParameter:'max_tokens'},'test','alpha',context,async () => new Response('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n',{headers:{'content-type':'text/event-stream'}}));
    const events: z.infer<typeof RunEvent>[] = [];
    await expect((async () => { for await (const event of adapter.run(input,new AbortController().signal)) events.push(event); })()).rejects.toThrow('model_response_invalid');
    expect(events.every(event => event.type !== 'final')).toBe(true);
  });
});
