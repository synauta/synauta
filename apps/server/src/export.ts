// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import type { Message, Room, RoomParticipant, Run } from '@synauta/contracts';

export function markdownExport(room: Room, participants: RoomParticipant[], messages: Message[], runs: Run[], secrets: string[] = []) {
  const clean = (text: string) => secrets.filter(Boolean).reduce((value, secret) => value.split(secret).join('[redacted]'), text)
    .replace(/\b(?:sk-(?:ant-)?[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|npm_[A-Za-z0-9]{30,})\b/g, '[redacted]');
  const line = (text: string) => clean(text).replace(/[\r\n]/g, ' ').replace(/[|`]/g, '\\$&');
  const output = [`# ${line(room.title)}`, '', `Room: ${room.id}`, `Created: ${room.createdAt}`, `Mode: ${room.mode}`, '', '## Participants', '', '| Handle | Name | Enabled |', '| --- | --- | --- |'];
  for (const p of [...participants].sort((a, b) => a.position - b.position || a.handle.localeCompare(b.handle, 'en'))) output.push(`| ${p.handle} | ${line(p.displayName)} | ${p.enabled} |`);
  output.push('', '## Transcript', '');
  for (const message of [...messages].sort((a, b) => a.seq - b.seq)) { output.push(`### ${message.seq}. ${line(message.author)}${message.late ? ' (late)' : ''}`, '', `Message: ${message.id} · ${message.createdAt}`, '', clean(message.body), '');
    for (const file of message.attachments ?? []) output.push(`Attachment: ${file.id} · ${line(file.filename)} · ${file.mediaType} · ${file.size} bytes · SHA-256 ${file.sha256}`, '');
  }
  output.push('## Runs', '', '| Run | Status | Input tokens | Output tokens | Cost USD |', '| --- | --- | --- | --- | --- |');
  for (const run of [...runs].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))) output.push(`| ${run.id} | ${run.status} | ${run.usage?.inputTokens ?? 'unknown'} | ${run.usage?.outputTokens ?? 'unknown'} | ${run.usage?.costUsd ?? 'unmetered'} |`);
  const slug = clean(room.title).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'room';
  return {filename: `${room.createdAt.slice(0, 10)}-${slug}--${room.id}.md`, markdown: output.join('\n') + '\n'};
}
