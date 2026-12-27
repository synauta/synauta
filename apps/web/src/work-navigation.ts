// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Each request to show the Work page is a new visit: the sidebar's Work opens the list, an
 * Inbox Open opens that item. The page is keyed by the visit, so clicking Work again while
 * an item's detail is open returns to the list instead of keeping the old selection.
 */
export interface WorkVisit { id: string | null; visit: number }
export const firstWorkVisit: WorkVisit = {id: null, visit: 0};
export const nextWorkVisit = (current: WorkVisit, id: string | null = null): WorkVisit => ({id, visit: current.visit + 1});
export const workPageKey = ({id, visit}: WorkVisit) => `${visit}:${id ?? 'all'}`;

/** Only navigate to known views. Fragments never carry mutations. */
export function destination(hash: string): {room?: string; id?: string | undefined; kind: string} | null {
  if (!hash || hash === '#rooms') return {kind:'rooms'};
  if (/^#(inbox|work|goals|rules)$/.test(hash)) return {kind:hash.slice(1)};
  const page = /^#(approval|digest|decision|work)=([a-f0-9-]{36})$/.exec(hash);
  if (page) return {kind:page[1]!, id:page[2]!};
  const code = /^#code=([A-Za-z0-9-]{2,20})$/.exec(hash);
  if (code) return {kind:'code', id:code[1]!};
  const message = /^#room=([a-f0-9-]{36})&message=([1-9][0-9]{0,9})$/.exec(hash);
  if (message) return {room:message[1]!, kind:'message', id:message[2]};
  const room = /^#room=([a-f0-9-]{36})(?:&(?:(work|settings|tasks|schedules|participants)|(item|plan|turn|task|schedule)=([a-f0-9-]{36})))?$/.exec(hash);
  if (!room) return null;
  return {room:room[1]!, kind:room[2] ?? room[3] ?? 'room', id:room[4]};
}

export function navigate(hash: string) {
  if (location.hash !== hash) location.hash = hash;
  else window.dispatchEvent(new Event('hashchange'));
}
