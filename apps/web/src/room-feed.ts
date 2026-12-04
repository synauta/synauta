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
}) {
  let source: EventSource | null = null;
  let closed = false, polling = false, after = 0, lastFrame = Date.now();
  const accept = (messages: Message[]) => {
    if (closed) return;
    handlers.messages(messages);
    after = Math.max(after, ...messages.map(message => message.seq));
  };
  const connect = () => {
    if (closed) return;
    source?.close();
    handlers.connection(after ? 'reconnecting' : 'connecting');
    const current = new EventSource(`/v1/rooms/${roomId}/events?after=${after}`);
    source = current; lastFrame = Date.now();
    const listen = (event: string, receive: (data: string) => void) => current.addEventListener(event, value => {
      if (closed || source !== current) return;
      lastFrame = Date.now();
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
      void catchUp();
    };
  };
  const catchUp = async () => {
    if (closed || polling) return;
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
        source?.close(); handlers.unauthorized();
      }
    } finally { polling = false; }
  };
  const recover = () => {
    if (document.visibilityState === 'hidden' || closed) return;
    connect();
    void catchUp();
  };
  connect();
  const timer = window.setInterval(() => {
    if (document.visibilityState === 'hidden') return;
    if (Date.now() - lastFrame > 25000) connect();
    void catchUp();
  }, 15000);
  window.addEventListener('online', recover);
  document.addEventListener('visibilitychange', recover);
  return {
    refresh: recover,
    close() {
      closed = true; source?.close(); window.clearInterval(timer);
      window.removeEventListener('online', recover);
      document.removeEventListener('visibilitychange', recover);
    },
  };
}
