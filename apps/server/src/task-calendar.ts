// SPDX-License-Identifier: AGPL-3.0-only
import { Temporal } from '@js-temporal/polyfill';
import type { Calendar } from '@synauta/contracts';
import { DomainError } from './errors.js';

export interface Slot { dueAt: Date; key: string; skipped: boolean; localTime: string }
function zoned(local: Temporal.PlainDateTime, timezone: string, choice: 'earlier' | 'later') {
  return local.toZonedDateTime(timezone, {disambiguation: choice});
}
function slot(local: Temporal.PlainDateTime, timezone: string): Slot {
  const first = zoned(local, timezone, 'earlier');
  const missing = !first.toPlainDateTime().equals(local);
  const value = missing ? zoned(local, timezone, 'later') : first;
  return {dueAt:new Date(value.epochMilliseconds),key:local.toString({smallestUnit:'minute'}),skipped:missing,localTime:missing ? `${local.toString()} [${timezone}] (nonexistent local time; skipped)` : value.toString()};
}
export function validateCalendar(rule: Calendar) {
  try {
    // Named IANA zones only, never an implicit host zone or a fixed-offset recurrence.
    if (/^[+-]/.test(rule.timezone)) throw new RangeError();
    Temporal.Instant.fromEpochMilliseconds(0).toZonedDateTimeISO(rule.timezone);
    if (rule.kind === 'once') once(rule);
  } catch (error) { if (error instanceof DomainError) throw error; throw new DomainError('invalid_schedule_time'); }
}
function once(rule: Extract<Calendar,{kind:'once'}>): Slot {
  const local = Temporal.PlainDateTime.from(rule.localDateTime);
  const first = zoned(local,rule.timezone,'earlier'), last = zoned(local,rule.timezone,'later');
  if (!first.toPlainDateTime().equals(local) || !last.toPlainDateTime().equals(local)) throw new DomainError('nonexistent_local_time');
  if (first.epochMilliseconds !== last.epochMilliseconds && rule.offsetChoice === 'reject') throw new DomainError('ambiguous_local_time');
  const value = rule.offsetChoice === 'later' ? last : first;
  return {dueAt:new Date(value.epochMilliseconds),key:rule.localDateTime,skipped:false,localTime:value.toString()};
}
function around(rule: Exclude<Calendar,{kind:'once'}>, at: Date, backwards: boolean) {
  const date = Temporal.Instant.fromEpochMilliseconds(at.getTime()).toZonedDateTimeISO(rule.timezone).toPlainDate();
  const result: Slot[] = [];
  // A weekly schedule always has a candidate within eight local days. Bound recovery
  // by calendar distance from now, never iterate over every missed occurrence.
  for (let offset = -1; offset <= 9; offset++) {
    const day = date.add({days: backwards ? -offset : offset});
    if (rule.kind === 'weekly' && !rule.weekdays.includes(day.dayOfWeek)) continue;
    result.push(slot(day.toPlainDateTime(rule.time),rule.timezone));
  }
  return result.sort((a,b)=>a.dueAt.getTime()-b.dueAt.getTime() || a.key.localeCompare(b.key));
}
export function nextSlot(rule: Calendar, after: Date): Slot | null {
  validateCalendar(rule);
  const candidates = rule.kind === 'once' ? [once(rule)] : around(rule,after,false);
  return candidates.find(s=>s.dueAt.getTime()>after.getTime()) ?? null;
}
export function latestSlot(rule: Calendar, now: Date): Slot | null {
  validateCalendar(rule);
  const candidates = rule.kind === 'once' ? [once(rule)] : around(rule,now,true);
  return candidates.filter(s=>s.dueAt.getTime()<=now.getTime()).at(-1) ?? null;
}
export function previewCalendar(rule: Calendar, now: Date) {
  const occurrences: {dueAt:string;localTime:string;skipped:boolean}[] = [];
  let cursor = now;
  for (let i=0;i<3;i++) { const next=nextSlot(rule,cursor);if (!next) break;occurrences.push({dueAt:next.dueAt.toISOString(),localTime:next.localTime,skipped:next.skipped});cursor=next.dueAt; }
  if (!occurrences.length) throw new DomainError('schedule_time_in_past');
  return {occurrences};
}
