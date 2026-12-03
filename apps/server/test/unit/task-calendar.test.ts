// SPDX-License-Identifier: AGPL-3.0-only
import { describe,expect,it } from 'vitest';
import { CalendarRule } from '@synauta/contracts';
import { latestSlot,nextSlot,previewCalendar } from '../../src/task-calendar.js';

describe('named-zone room schedule calendar',()=>{
  it('keeps local wall time across daylight-saving changes and skips missing times',()=>{
    const rule=CalendarRule.parse({kind:'daily',timezone:'America/Toronto',time:'02:30'});
    const p=previewCalendar(rule,new Date('2027-03-13T08:00:00Z'));
    expect(p.occurrences.map(x=>[x.dueAt,x.skipped])).toEqual([['2027-03-14T07:30:00.000Z',true],['2027-03-15T06:30:00.000Z',false],['2027-03-16T06:30:00.000Z',false]]);
  });
  it('uses only the first repeated recurring time',()=>{
    const r=CalendarRule.parse({kind:'daily',timezone:'America/Toronto',time:'01:30'});
    expect(nextSlot(r,new Date('2027-11-07T04:00:00Z'))?.dueAt.toISOString()).toBe('2027-11-07T05:30:00.000Z');
    expect(nextSlot(r,new Date('2027-11-07T05:30:00Z'))?.dueAt.toISOString()).toBe('2027-11-08T06:30:00.000Z');
    expect(latestSlot(r,new Date('2027-11-07T06:40:00Z'))?.dueAt.toISOString()).toBe('2027-11-07T05:30:00.000Z');
  });
  it('requires explicit ambiguous one-time choices and refuses nonexistent times',()=>{
    const rule={kind:'once',timezone:'America/Toronto',localDateTime:'2027-11-07T01:30'};
    expect(()=>previewCalendar(CalendarRule.parse(rule),new Date('2027-01-01'))).toThrow('ambiguous_local_time');
    for(const [offsetChoice,utc] of [['earlier','05'],['later','06']]) expect(previewCalendar(CalendarRule.parse({...rule,offsetChoice}),new Date('2027-01-01')).occurrences[0]?.dueAt).toBe(`2027-11-07T${utc}:30:00.000Z`);
    expect(()=>previewCalendar(CalendarRule.parse({...rule,localDateTime:'2027-03-14T02:30',offsetChoice:'later'}),new Date('2027-01-01'))).toThrow('nonexistent_local_time');
  });
  it('recovers the latest weekly slot without iterating over elapsed years',()=>{
    const r=CalendarRule.parse({kind:'weekly',timezone:'Asia/Kathmandu',time:'09:00',weekdays:[1,5]});
    expect(latestSlot(r,new Date('2040-01-06T10:00:00Z'))?.dueAt.toISOString()).toBe('2040-01-06T03:15:00.000Z');
    expect(previewCalendar(r,new Date('2040-01-06T10:00:00Z')).occurrences).toHaveLength(3);
  });
  it('validates zones, dates, clocks and weekdays',()=>{
    for(const timezone of ['No/Such_Zone','+05:00']) expect(()=>previewCalendar(CalendarRule.parse({kind:'daily',timezone,time:'09:00'}),new Date())).toThrow('invalid_schedule_time');
    expect(()=>previewCalendar(CalendarRule.parse({kind:'once',timezone:'UTC',localDateTime:'2027-02-30T12:00'}),new Date())).toThrow();
    expect(CalendarRule.safeParse({kind:'weekly',timezone:'UTC',time:'24:00',weekdays:[]}).success).toBe(false);
  });
});
