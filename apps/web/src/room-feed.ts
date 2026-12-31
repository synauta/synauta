// SPDX-License-Identifier: AGPL-3.0-only
import type { Message } from '@synauta/contracts';
import { api, ApiError } from './api.js';

type History = {messages: Message[]; nextAfterSeq: number; hasMore: boolean};
export type Connection = 'connecting' | 'live' | 'reconnecting';

/** SSE provides live drafts; durable history also catches up after a silent stall. */
export function roomFeed<T>(roomId: string, handlers: {
  messages: (messages: Message[]) => void;
  state: (state: T) => void;
  draft: (draft: {runId: string; text: string}) => void;
  connection: (state: Connection) => void;
  unauthorized: () => void;
  /** Whether messages earlier than the loaded ones exist. */
  earlier?: (available: boolean) => void;
}) {
  let source: EventSource | null = null;
  let closed = false, polling = false, after = 0, lastFrame = Date.now(), failures = 0, oldest = 0, loadingEarlier = false, hasEarlier = false;
  const accept = (messages: Message[]) => {
    if (closed) return;
    handlers.messages(messages);
    after = Math.max(after, ...messages.map(message => message.seq));
    if (messages.length) oldest = oldest ? Math.min(oldest, ...messages.map(message => message.seq)) : Math.min(...messages.map(message => message.seq));
  };
  // A room opens at its latest page; earlier pages load on request (scrolling up).
  /** Returns how many messages arrived. */
  const loadEarlier = async () => {
    if (closed || loadingEarlier || (oldest && !hasEarlier)) return 0;
    loadingEarlier = true;
    try {
      const history = await api<History>(`/v1/rooms/${roomId}/messages?before=${oldest || 2147483647}&limit=100`);
      if (closed) return 0;
      accept(history.messages);
      hasEarlier = history.hasMore; handlers.earlier?.(hasEarlier);
      return history.messages.length;
    } finally { loadingEarlier = false; }
  };
  const connect = () => {
    if (closed) return;
    source?.close();
    handlers.connection(after ? 'reconnecting' : 'connecting');
    const current = new EventSource(`/v1/rooms/${roomId}/events?after=${after}`);
    source = current; lastFrame = Date.now();
    const listen = (event: string, receive: (data: string) => void) => current.addEventListener(event, value => {
      if (closed || source !== current) return;
      lastFrame = Date.now(); failures = 0;
      handlers.connection('live');
      try { receive((value as MessageEvent<string>).data); } catch { handlers.connection('reconnecting'); }
    });
    listen('connected', () => {});
    listen('heartbeat', () => {});
    listen('messages', data => accept(JSON.parse(data) as Message[]));
    listen('state', data => handlers.state(JSON.parse(data) as T));
    listen('draft', data => handlers.draft(JSON.parse(data) as {runId: string; text: string}));
    current.onerror = () => {
      if (closed || source !== current) return;
      handlers.connection('reconnecting');
      // The browser retries a dropped stream itself, but not a refused one
      // (an expired access window or a full server): catch up, which also
      // renews the sign-in, then reconnect promptly instead of waiting for the stall check.
      if (current.readyState === EventSource.CLOSED) {
        const delay = Math.min(10000, 1000 * 2 ** failures++);
        void catchUp().finally(() => window.setTimeout(() => { if (!closed && source === current && document.visibilityState === 'visible') connect(); }, delay));
      } else void catchUp();
    };
  };
  const catchUp = async () => {
    if (closed || polling || document.visibilityState === 'hidden') return;
    polling = true;
    try {
      // Bound each pass; a later pass resumes from the last received sequence.
      for (let page = 0; page < 10 && !closed; page++) {
        const history = await api<History>(`/v1/rooms/${roomId}/messages?after=${after}&limit=200`);
        if (closed) return;
        accept(history.messages);
        if (!history.hasMore || !history.messages.length) break;
      }
    } catch (error) {
      if (!closed && error instanceof ApiError && error.status === 401) {
        source?.close(); source = null; handlers.unauthorized();
      }
    } finally { polling = false; }
  };
  const recover = () => {
    if (document.visibilityState === 'hidden' || closed) return;
    connect();
    void catchUp();
  };
  void loadEarlier().catch(() => {}).finally(connect);
  const timer = window.setInterval(() => {
    if (document.visibilityState === 'hidden') return;
    if (Date.now() - lastFrame > 25000) connect();
    void catchUp();
  }, 15000);
  window.addEventListener('online', recover);
  document.addEventListener('visibilitychange', recover);
  return {
    refresh: recover,
    earlier: () => loadEarlier().catch(() => 0),
    close() {
      closed = true; source?.close(); window.clearInterval(timer);
      window.removeEventListener('online', recover);
      document.removeEventListener('visibilitychange', recover);
    },
  };
}
