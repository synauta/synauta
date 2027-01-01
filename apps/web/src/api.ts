// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
let renewal: Promise<number> | null = null;
let csrf = '';
export function setCsrf(value: string) { csrf = value; }
export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, readonly body: unknown = null) { super(code.replaceAll('_', ' ')); }
}
export async function request(path: string, method = 'GET', body?: unknown, key?: string, retried = false): Promise<Response> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (body instanceof File) { headers['content-type'] = 'application/octet-stream'; headers['x-synauta-filename'] = encodeURIComponent(body.name); headers['x-synauta-file-size'] = String(body.size); }
  if (csrf) headers['x-synauta-csrf'] = csrf;
  if (key) headers['idempotency-key'] = key;
  const response = await fetch(path, {method, credentials: 'same-origin', headers, ...(body === undefined ? {} : {body: body instanceof File ? body : JSON.stringify(body)})});
  if (response.status === 401 && path.startsWith('/v1/') && csrf && !retried) {
    renewal ??= fetch('/auth/refresh', {method: 'POST', credentials: 'same-origin', headers: {'x-synauta-csrf': csrf}}).then(async r => {
      if (r.status === 409 && (await r.json() as {error?: string}).error === 'session_changed') window.location.replace('/');
      return r.status;
    }).catch(() => 0).finally(() => { renewal = null; });
    const status = await renewal;
    if (status >= 200 && status < 300) return request(path, method, body, key, true);
    if (status !== 401) throw new ApiError(status, 'session_refresh_unavailable');
  }
  if (!response.ok) {
    const error: unknown = await response.json().catch(() => null);
    const code = error && typeof error === 'object' && 'error' in error && typeof error.error === 'string' ? error.error : 'request_failed';
    if (code === 'session_changed') window.location.replace('/');
    if (response.status === 401 && path.startsWith('/v1/')) window.dispatchEvent(new Event('synauta:unauthorized'));
    throw new ApiError(response.status, code, error);
  }
  return response;
}
export async function api<T>(path: string, method = 'GET', body?: unknown, key?: string): Promise<T> { return (await request(path, method, body, key)).json() as Promise<T>; }
export function errorText(error: unknown) {
  if (!(error instanceof ApiError)) return 'Connection unavailable. Please try again.';
  if (error.code === 'execution_hold') return 'The previous run may still be active. Confirm it stopped and resolve the execution hold in Needs you or Agents & connections → Run details before retrying.';
  return error.message;
}
