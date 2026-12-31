// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from 'vitest';
import { planRequest, planSummary, seatId } from '../src/plan.js';

const seats = [{id: 'p1', handle: 'organiser', enabled: true}, {id: 'p2', handle: 'checker', enabled: true}, {id: 'p3', handle: 'away', enabled: false}];

it('builds a planning request from a goal file, titled by its first line', () => {
  expect(planRequest('# Clean-up day\n\nA clean park by spring.\n', seatId(seats, '@organiser'), 'p2')).toEqual({title: 'Clean-up day', goal: '# Clean-up day\n\nA clean park by spring.', planner: {participantId: 'p1', reviewerId: 'p2'}});
  expect(planRequest('A clean park.', 'p1', 'p2', 'Spring').title).toBe('Spring');
  expect(() => planRequest('  ', 'p1', 'p2')).toThrow('empty');
  expect(() => seatId(seats, 'away')).toThrow('No enabled participant @away');
});

it('lists a plan\'s items with outcomes, handles and dependencies by position', () => {
  const plan = {id: 'x', title: 'Clean-up day', state: 'running', outcome: 'blocked', waitingFor: 'blocked', pending: null, briefing: null, totals: {turns: 2, seconds: 60, costUsd: 0}, planningItemId: null, items: [
    {id: 'a', position: 1, spec: {title: 'Book the park', makerId: 'p1', reviewerIds: ['p2']}, status: 'stopped', dependsOn: [], independent: false, origin: 'planner', blockedBy: null, workItemId: 'w1', outcome: 'ended_unmet'},
    {id: 'b', position: 2, spec: {title: 'Recruit volunteers', makerId: 'p1', reviewerIds: ['p2']}, status: 'blocked', dependsOn: ['a'], independent: true, origin: 'planner', blockedBy: '"Book the park" ended as stopped', workItemId: null, outcome: 'blocked'},
  ]};
  expect(planSummary(plan, seats).items).toEqual([
    {position: 1, id: 'a', title: 'Book the park', status: 'stopped', outcome: 'ended_unmet', maker: '@organiser', reviewers: ['@checker'], dependsOn: [], independent: false, origin: 'planner', workItemId: 'w1'},
    {position: 2, id: 'b', title: 'Recruit volunteers', status: 'blocked', outcome: 'blocked', maker: '@organiser', reviewers: ['@checker'], dependsOn: [1], independent: true, origin: 'planner', blockedBy: '"Book the park" ended as stopped', workItemId: null},
  ]);
  expect(planSummary(plan, seats)).toMatchObject({state: 'running', outcome: 'blocked', waitingFor: 'blocked'});
});
