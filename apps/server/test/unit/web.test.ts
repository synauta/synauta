// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import { BrowserAuth } from '../../src/browser-auth.js';
import { parseReplyRequests } from '../../src/chains.js';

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
