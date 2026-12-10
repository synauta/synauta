// SPDX-License-Identifier: AGPL-3.0-only

/** Live room streams admitted for one workspace and for the whole process. */
export const STREAMS_PER_WORKSPACE = 12;
export const STREAMS_PER_PROCESS = 300;
let processStreams = 0;

export interface RoomSnapshot { state: string; latestSeq: number }
type Listener = (snapshot: RoomSnapshot) => void;

/**
 * One poll per watched room, shared by every open page of that room, so the
 * cost follows the number of watched rooms rather than browser tabs.
 */
export class RoomWatch {
  private readonly rooms = new Map<string, {listeners: Set<Listener>; last?: RoomSnapshot; timer?: ReturnType<typeof setTimeout> | undefined; started?: boolean}>();
  private readonly streams: {close: () => void}[] = [];
  constructor(private readonly load: (roomId: string) => Promise<RoomSnapshot>, private readonly intervalMs = 1000) {}

  /** Admit a stream; the oldest stream of this workspace is closed when full. Returns null when the process is full. */
  admit(close: () => void): (() => void) | null {
    if (this.streams.length >= STREAMS_PER_WORKSPACE) this.streams.shift()!.close();
    else if (processStreams >= STREAMS_PER_PROCESS) return null;
    else processStreams++;
    const entry = {close};
    this.streams.push(entry);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const index = this.streams.indexOf(entry);
      if (index >= 0) { this.streams.splice(index, 1); processStreams--; }
    };
  }

  subscribe(roomId: string, listener: Listener): () => void {
    let room = this.rooms.get(roomId);
    if (!room) { room = {listeners: new Set()}; this.rooms.set(roomId, room); }
    room.listeners.add(listener);
    if (room.last) listener(room.last);
    if (!room.started) { room.started = true; void this.poll(roomId); }
    return () => {
      const current = this.rooms.get(roomId);
      if (!current) return;
      current.listeners.delete(listener);
      if (!current.listeners.size) { if (current.timer) clearTimeout(current.timer); this.rooms.delete(roomId); }
    };
  }

  private async poll(roomId: string) {
    const room = this.rooms.get(roomId);
    if (!room) return;
    room.timer = undefined;
    try {
      const snapshot = await this.load(roomId);
      if (this.rooms.get(roomId) === room && !(room.last && room.last.state === snapshot.state && room.last.latestSeq === snapshot.latestSeq)) {
        room.last = snapshot;
        for (const listener of room.listeners) listener(snapshot);
      }
    } catch { /* A failed poll keeps the last snapshot; the next poll retries. */ }
    // Schedule after completion so a slow database never stacks polls.
    if (this.rooms.get(roomId) === room) room.timer = setTimeout(() => void this.poll(roomId), this.intervalMs);
  }
}

/** Test hook: the process-wide count of admitted streams. */
export const admittedStreams = () => processStreams;
