// SPDX-License-Identifier: AGPL-3.0-only
// Which agent conversation belongs to which work item (P6), kept in the connector's private state
// directory so a restarted connector can reopen it. Only ids and a sequence number are stored,
// never conversation content.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export type SessionStart = 'new' | 'continued' | 'resumed' | 'loaded';
type Entry = {sessionId: string; delivered: number; at: number};
/** At most this many saved conversations; the least recently used go first. */
export const SAVED_SESSION_LIMIT = 256;
/** A conversation unused this long is forgotten. */
const MAX_AGE = 30 * 24 * 3600 * 1000;

export class SessionStore {
  private queue = Promise.resolve();
  constructor(private readonly directory: string) {}
  private get file() { return join(this.directory, 'sessions.json'); }
  private async read(): Promise<Record<string, Entry>> {
    try {
      const value = JSON.parse(await readFile(this.file, 'utf8')) as {version?: unknown; entries?: unknown};
      if (value.version !== 1 || !value.entries || typeof value.entries !== 'object') return {};
      const now = Date.now(), entries: Record<string, Entry> = {};
      for (const [key, entry] of Object.entries(value.entries as Record<string, Partial<Entry>>))
        if (typeof entry.sessionId === 'string' && entry.sessionId.length <= 200 && Number.isSafeInteger(entry.delivered) && typeof entry.at === 'number' && now - entry.at < MAX_AGE)
          entries[key] = {sessionId: entry.sessionId, delivered: entry.delivered!, at: entry.at};
      return entries;
    } catch (error) {
      // A missing or damaged file only means no conversation can be reopened.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.error('Saved agent conversations could not be read; turns start fresh.');
      return {};
    }
  }
  private write(entries: Record<string, Entry>) {
    return (async () => {
      await mkdir(this.directory, {recursive: true, mode: 0o700});
      await writeFile(this.file + '.tmp', JSON.stringify({version: 1, entries}), {mode: 0o600});
      await rename(this.file + '.tmp', this.file);
    })();
  }
  async get(key: string): Promise<{sessionId: string; delivered: number} | undefined> {
    await this.queue;
    const entry = (await this.read())[key];
    return entry ? {sessionId: entry.sessionId, delivered: entry.delivered} : undefined;
  }
  set(key: string, value: {sessionId: string; delivered: number}) {
    const next = this.queue.then(async () => {
      const entries = await this.read();
      entries[key] = {...value, at: Date.now()};
      const kept = Object.entries(entries).sort((a, b) => b[1].at - a[1].at).slice(0, SAVED_SESSION_LIMIT);
      await this.write(Object.fromEntries(kept));
    });
    this.queue = next.catch(() => {});
    return next;
  }
}
