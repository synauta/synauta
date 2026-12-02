// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import type { RoomParticipant } from '@synauta/contracts';
import { DomainError } from './errors.js';

export function routeHuman(body: string, participants: RoomParticipant[]): RoomParticipant[] {
  const enabled = participants.filter(p => p.enabled).sort((a, b) => a.position - b.position || a.handle.localeCompare(b.handle));
  const byHandle = new Map(enabled.map(p => [p.handle, p]));
  const selected = new Map<string, RoomParticipant>();
  for (const match of body.matchAll(/(?:^|[\s(])@([A-Za-z0-9_-]+)(?![A-Za-z0-9_-])/g)) {
    const handle = match[1]!.toLowerCase();
    if (handle === 'all') { for (const participant of enabled) selected.set(participant.id, participant); continue; }
    const participant = byHandle.get(handle);
    if (!participant) throw new DomainError('unknown_participant_handle');
    selected.set(participant.id, participant);
  }
  return [...selected.values()];
}
