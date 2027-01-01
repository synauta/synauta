// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { afterEach, expect, it, vi } from 'vitest';
import { ApiError, request, setCsrf } from '../../../web/src/api.js';

afterEach(() => { setCsrf(''); vi.unstubAllGlobals(); });
it('keeps the browser session on a transient renewal failure and signs out only on rejection', async () => {
  const dispatch = vi.fn(); vi.stubGlobal('window', {dispatchEvent: dispatch}); setCsrf('synthetic-csrf');
  for (const status of [429, 503, 0, 401]) {
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({error: 'unauthorized'}, {status: 401}));
    if (status === 0) fetcher.mockRejectedValueOnce(new Error('Synthetic network outage'));
    else fetcher.mockResolvedValueOnce(Response.json({error: 'synthetic'}, {status}));
    vi.stubGlobal('fetch', fetcher); dispatch.mockClear();
    await expect(request('/v1/status')).rejects.toBeInstanceOf(ApiError);
    expect(dispatch).toHaveBeenCalledTimes(status === 401 ? 1 : 0);
  }
});
it('renews then retries an expired API request exactly once', async () => {
  const dispatch = vi.fn(); vi.stubGlobal('window', {dispatchEvent: dispatch}); setCsrf('synthetic-csrf');
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json({error: 'unauthorized'}, {status: 401})).mockResolvedValueOnce(Response.json({ok: true})).mockResolvedValueOnce(Response.json({ok: true}));
  vi.stubGlobal('fetch', fetcher);
  expect((await request('/v1/status')).status).toBe(200); expect(fetcher).toHaveBeenCalledTimes(3); expect(dispatch).not.toHaveBeenCalled();
});
it('reloads instead of reusing workspace state after an account switch in another tab', async () => {
  const replace = vi.fn(); vi.stubGlobal('window', {dispatchEvent: vi.fn(), location: {replace}}); setCsrf('old-session');
  for (const duringRenewal of [false, true]) {
    const fetcher = vi.fn();
    if (duringRenewal) fetcher.mockResolvedValueOnce(Response.json({error: 'unauthorized'}, {status: 401}));
    fetcher.mockResolvedValueOnce(Response.json({error: 'session_changed'}, {status: 409}));
    vi.stubGlobal('fetch', fetcher); replace.mockClear();
    await expect(request('/v1/rooms')).rejects.toBeInstanceOf(ApiError);
    expect(replace).toHaveBeenCalledWith('/');
    expect(fetcher.mock.calls[0]![1].headers['x-synauta-csrf']).toBe('old-session');
  }
});
