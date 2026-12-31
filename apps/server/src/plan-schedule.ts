// SPDX-License-Identifier: AGPL-3.0-only
// Which items of a work plan may start, and which are blocked (P1).
// A selected item that has not started waits for its prerequisites:
// - every item it depends on, and
// - unless it is independent, the previous selected item that is not independent
//   (the one-at-a-time order: each starts when the owner accepts the one before).
// An item that is not independent also waits while another such item is open, so
// selecting an earlier item later never runs two of them at once.
// A prerequisite is met when its work item is accepted, or when the owner let the
// plan go on without it (waived). An item replaced by an approved split stands for
// its selected or started replacements. An item is blocked when a
// prerequisite ended without being accepted, is itself blocked, or will never run
// because it is not selected. Only an item's dependants are held; unrelated items
// go on. When nothing is open and nothing can start, the items left wait in a circle
// and are blocked too, so a plan is never done with selected work left undone.
// P10: when the plan keeps going while the owner decides, an item waiting for the owner
// neither takes the one-at-a-time place nor holds the next item in the order; only the
// items that depend on it wait for it.
import { dependencyCycle } from '@synauta/contracts';
import { quoted } from './briefing.js';

export type ScheduleItem = {id: string; title: string; selected: boolean; started: boolean; state: string | null; dependsOn: string[]; independent: boolean; waived: boolean; replacedBy?: string[];
  /** It waits for a change of the plan to be decided: it does not start, and the order goes on without it. */
  held?: boolean};
export type Schedule = {startable: string[]; blocked: Map<string, string>};

const ENDED = ['accepted', 'stopped', 'failed'];
/** Work item states that wait for the owner. */
export const WAITING_FOR_OWNER = ['waiting_for_you', 'ready_for_you'];
const UNACCEPTED = ['stopped', 'failed'];
export const CIRCLE = 'it waits in a circle of dependencies and order';

function graph(items: ScheduleItem[]) {
  const byId = new Map(items.map(i => [i.id, i])), ordered = items.filter(i => i.selected || i.started);
  /** The item a split part replaces. */
  const partOf = new Map(items.flatMap(i => (i.replacedBy ?? []).map(r => [r, i.id] as const)));
  /** An item replaced by a split stands for its replacements. */
  const expand = (id: string, seen = new Set<string>()): string[] => {
    const item = byId.get(id);
    // Approval also rewires named dependencies to the individual parts. Keep the
    // stored edges for re-selection, but skip an unselected part on either path.
    if (!item || (partOf.has(id) && !item.selected && !item.started)) return [];
    if (!item.replacedBy?.length || seen.has(id)) return [id];
    seen.add(id);
    return item.replacedBy.flatMap(r => expand(r, seen));
  };
  /** What an item that has not started waits for, with the selection given. */
  const prerequisites = (item: ScheduleItem) => {
    const ids = [...item.dependsOn];
    if (!item.independent && (item.selected || item.started)) {
      // The previous item in the order that is not independent; a split item's parts skip the item they replace.
      const before = ordered.slice(0, Math.max(0, ordered.indexOf(item))).filter(i => !i.independent && !i.held).reverse().find(i => !expand(i.id).includes(item.id));
      // An item after a split waits for the whole split, not only its last part in the order.
      let wait = before?.id;
      while (wait && partOf.has(wait) && !expand(partOf.get(wait)!).includes(item.id)) wait = partOf.get(wait)!;
      if (wait) ids.push(...expand(wait).filter(id => !byId.get(id)?.held));
    }
    return [...new Set(ids.flatMap(id => expand(id)))].filter(id => id !== item.id);
  };
  /** The prerequisites an item names itself, not the order. */
  const named = (item: ScheduleItem) => new Set(item.dependsOn.flatMap(id => expand(id)));
  /** Whether an item that a split replaced still has a turn to end: its parts, at any depth, wait for that. */
  const replacing = (id: string): boolean => {
    const from = byId.get(partOf.get(id) ?? '');
    return Boolean(from && ((from.started && !ENDED.includes(String(from.state))) || replacing(from.id)));
  };
  return {byId, prerequisites, named, replacing};
}

export function schedule(items: ScheduleItem[], keepGoing = false): Schedule {
  const {byId, prerequisites, named, replacing} = graph(items);
  const met = (i: ScheduleItem) => !i.replacedBy?.length && (i.state === 'accepted' || i.waived);
  /** An item that waits for the owner while the plan keeps going (P10). */
  const asideForOwner = (i: ScheduleItem) => keepGoing && i.started && WAITING_FOR_OWNER.includes(String(i.state));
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
      if (p.started && UNACCEPTED.includes(String(p.state))) reason = `${quoted(p.title)} ended as ${p.state}`;
      else if (!p.started && !p.selected) reason = `${quoted(p.title)} is not selected`;
      else if (!p.started && blocker(p)) reason = `${quoted(p.title)} is blocked`;
      if (reason) break;
    }
    visiting.delete(item.id);
    if (reason) blocked.set(item.id, reason);
    return reason;
  };
  const open = items.filter(i => i.started && !ENDED.includes(String(i.state)));
  // Only open items that do not wait for the owner take the one-at-a-time place.
  const occupying = open.filter(i => !asideForOwner(i) && !i.held);
  const startable: string[] = [];
  for (const item of items) {
    // An item split before it started runs only as its parts.
    if (!item.selected || item.started || item.held || item.replacedBy?.length || replacing(item.id) || blocker(item)) continue;
    const own = named(item);
    if (!prerequisites(item).every(id => met(byId.get(id)!) || (!own.has(id) && asideForOwner(byId.get(id)!)))) continue;
    // One at a time: an item that is not independent waits while another such item is open,
    // or one picked to start before it in this pass.
    if (!item.independent && (occupying.some(o => !o.independent) || startable.some(id => !byId.get(id)!.independent))) continue;
    startable.push(item.id);
  }
  // Nothing runs and nothing can start: what is left waits in a circle.
  if (!startable.length && !open.length && !items.some(i => i.held)) for (const item of items) if (item.selected && !item.started && !item.replacedBy?.length && !blocked.has(item.id)) blocked.set(item.id, CIRCLE);
  return {startable, blocked};
}

/**
 * A circle among items that have not started, counting dependencies, the one-at-a-time order of
 * selected items and split replacements, as the ids along it; null when there is none.
 */
export function scheduleCycle(all: ScheduleItem[]): string[] | null {
  // A held item takes its place in the order again.
  const items = all.map(i => ({...i, held: false}));
  const {byId, prerequisites} = graph(items);
  const waiting = items.filter(i => !i.started);
  return dependencyCycle(waiting.map(i => ({id: i.id, dependsOn: prerequisites(i).filter(id => !byId.get(id)?.started)})));
}
