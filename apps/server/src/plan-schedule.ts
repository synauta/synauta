// SPDX-License-Identifier: AGPL-3.0-only
// Which items of a work plan may start, and which are blocked (P1).
// A selected item that has not started waits for its prerequisites:
// - every item it depends on, and
// - unless it is independent, the previous selected item that is not independent
//   (the one-at-a-time order: each starts when the owner accepts the one before).
// A prerequisite is met when its work item is accepted, or when the owner let the
// plan go on without it (waived). An item is blocked when a prerequisite ended
// without being accepted, is itself blocked, or will never run because it is not
// selected. Only an item's dependants are held; unrelated items go on.

export type ScheduleItem = {id: string; title: string; selected: boolean; started: boolean; state: string | null; dependsOn: string[]; independent: boolean; waived: boolean};
export type Schedule = {startable: string[]; blocked: Map<string, string>};

const ENDED_UNACCEPTED = ['stopped', 'failed'];

export function schedule(items: ScheduleItem[]): Schedule {
  const byId = new Map(items.map(i => [i.id, i])), selected = items.filter(i => i.selected || i.started);
  const prerequisites = (item: ScheduleItem) => {
    const ids = item.dependsOn.filter(id => byId.has(id));
    if (!item.independent) {
      const before = selected.slice(0, selected.indexOf(item)).filter(i => !i.independent);
      if (before.length) ids.push(before[before.length - 1]!.id);
    }
    return [...new Set(ids)];
  };
  const met = (i: ScheduleItem) => i.state === 'accepted' || i.waived;
  const blocked = new Map<string, string>(), visiting = new Set<string>();
  /** Why an item that has not started cannot run, or null. */
  const blocker = (item: ScheduleItem): string | null => {
    if (blocked.has(item.id)) return blocked.get(item.id)!;
    if (item.started || visiting.has(item.id)) return null;
    visiting.add(item.id);
    let reason: string | null = null;
    for (const id of prerequisites(item)) {
      const p = byId.get(id)!;
      if (met(p)) continue;
      if (p.started && ENDED_UNACCEPTED.includes(String(p.state))) reason = `"${p.title}" ended as ${p.state}`;
      else if (!p.started && !p.selected) reason = `"${p.title}" is not selected`;
      else if (!p.started && blocker(p)) reason = `"${p.title}" is blocked`;
      if (reason) break;
    }
    visiting.delete(item.id);
    if (reason) blocked.set(item.id, reason);
    return reason;
  };
  const startable: string[] = [];
  for (const item of items) {
    if (!item.selected || item.started) continue;
    if (blocker(item)) continue;
    if (prerequisites(item).every(id => met(byId.get(id)!))) startable.push(item.id);
  }
  return {startable, blocked};
}
