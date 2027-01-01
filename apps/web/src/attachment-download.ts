// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { ApiError, request } from './api.js';

// Keep browser previews and explicit downloads below the server's stream limit.
export function downloadQueue(limit = 2) {
  let active = 0; const waiting: (() => void)[] = [];
  return async <T>(work: () => Promise<T>): Promise<T> => {
    if (active >= limit) await new Promise<void>(resolve => waiting.push(resolve));
    else active++;
    try { return await work(); }
    finally { const next = waiting.shift(); if (next) next(); else active--; }
  };
}
const queued = downloadQueue();
export const attachmentBlob = (id: string, preview = false, cancelled = () => false) => queued(async () => {
  for (let attempt = 0; ; attempt++) {
    if (cancelled()) return null;
    try { return await (await request(`/v1/attachments/${id}${preview ? '?preview=1' : ''}`)).blob(); }
    catch (error) {
      if (!(error instanceof ApiError && error.code === 'download_busy') || attempt >= 3) throw error;
      await new Promise(resolve => setTimeout(resolve, 500 * 2 ** attempt));
    }
  }
});
