// SPDX-License-Identifier: AGPL-3.0-only
import type { Message } from '@synauta/contracts';

export type TaskEntry = {kind: 'task'; taskId: string; title: string; messages: Message[]};
type Entry = TaskEntry | {kind: 'message'; message: Message};
export function roomEntries(messages: Message[]): Entry[] {
  const entries: Entry[] = [], tasks = new Map<string, TaskEntry>();
  for (const message of messages) {
    if (!message.taskId) { entries.push({kind:'message', message}); continue; }
    let task = tasks.get(message.taskId);
    if (!task) { task = {kind:'task',taskId:message.taskId,title:message.taskTitle ?? 'Room task',messages:[]}; tasks.set(message.taskId, task); entries.push(task); }
    task.messages.push(message);
  }
  // Keep completed replies visible where their live drafts were displayed.
  const sequence=(entry:Entry)=>entry.kind==='task'?entry.messages.at(-1)!.seq:entry.message.seq;
  return entries.sort((a,b)=>sequence(a)-sequence(b));
}
