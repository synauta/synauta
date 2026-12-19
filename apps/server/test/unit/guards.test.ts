// SPDX-License-Identifier: AGPL-3.0-only
// P5: cost limits apply only when set, the tighter of two limits treats "none" as the loosest, a plan's
// allowance says which part is used up, and the owner sees why the plan paused and how to extend it.
import { expect, it } from 'vitest';
import { ConnectorLimits, RoomLimits, WorkPlanExtend, connectorLimits } from '@synauta/contracts';
import { overCostLimit, tighterLimits } from '../../src/execution.js';
import { planAllowance, planStop } from '../../src/work-plan-store.js';
import { planCard } from '../../src/decision-card.js';
import { systemBriefing } from '../../src/briefing.js';

it('has no cost limit unless one is set, and stops at the limit itself only for a run of unknown cost', () => {
  expect(overCostLimit(1000, null)).toBe(false);
  expect(overCostLimit(1, 1)).toBe(false);
  expect(overCostLimit(1.01, 1)).toBe(true);
  expect(overCostLimit(1, 1, true)).toBe(true);
  expect(overCostLimit(0.5, 1, true)).toBe(false);
});

it('narrows limits to the lower value, where no cost limit is the loosest', () => {
  expect(tighterLimits({a: 3, cost: null as number | null}, {a: 2, cost: 5})).toEqual({a: 2, cost: 5});
  expect(tighterLimits({a: 1, cost: 4 as number | null}, {a: 2, cost: null})).toEqual({a: 1, cost: 4});
  expect(tighterLimits({cost: null as number | null}, {cost: null})).toEqual({cost: null});
});

it('defaults rooms to a two-hour follow-up window and no cost limit, and sends connectors the shape they know', () => {
  const room = RoomLimits.parse({});
  expect(room).toMatchObject({maxChainMinutes: 120, maxChainCostUsd: null});
  const sent = connectorLimits({...room, maxRunSeconds: 60} as typeof room);
  expect(sent).not.toHaveProperty('maxChainMinutes');
  expect(sent.maxChainCostUsd).toBe(100);
  expect(connectorLimits({...room, maxChainCostUsd: 2}).maxChainCostUsd).toBe(2);
  expect(() => ConnectorLimits.parse(sent)).not.toThrow();
});

it('says which part of a plan allowance is used up, and holds only metered agents for cost', () => {
  expect(planAllowance({seconds: 3600, costUsd: null}, {seconds: 100, meteredUsd: 999})).toMatchObject({secondsLeft: 3500, timeStop: null, costStop: null});
  const time = planAllowance({seconds: 3600, costUsd: null}, {seconds: 3600, meteredUsd: 0});
  expect(time.timeStop).toEqual({reason: 'plan_limit', limit: 'time', value: '1 h'});
  expect(planStop(time, false)).toEqual(time.timeStop);
  const cost = planAllowance({seconds: 600, costUsd: 2}, {seconds: 10, meteredUsd: 2});
  expect(cost.costStop).toEqual({reason: 'plan_limit', limit: 'cost', value: '$2'});
  expect(planStop(cost, true)).toEqual(cost.costStop);
  expect(planStop(cost, false)).toBeNull();
  // A $0 limit is used up from the start, for metered agents only.
  expect(planStop(planAllowance({seconds: 600, costUsd: 0}, {seconds: 0, meteredUsd: 0}), false)).toBeNull();
  // The owner removes a plan's cost limit with null.
  expect(WorkPlanExtend.parse({costUsd: null})).toEqual({costUsd: null});
});

it('asks the owner to extend a plan that used up its allowance, in the room language', () => {
  const card = planCard({state: 'paused', waitingFor: 'paused', pending: null, milestone: null, planner: false, limit: true}, 'en');
  expect(card?.options.map(o => o.action)).toEqual(['extend', 'stop']);
  expect(planCard({state: 'paused', waitingFor: 'paused', pending: null, milestone: null, planner: false, limit: true}, 'zh-CN')?.options[0]?.label).toBe('提高额度');
  const en = systemBriefing({reason: 'plan_limit', limit: 'time', value: '24 h'}, 'Food drive', 'en');
  expect(en.done).toContain('execution time allowance (24 h)');
  expect(en.decision).toContain('extend the plan\'s allowance');
  const zh = systemBriefing({reason: 'plan_limit', limit: 'cost', value: '$5'}, 'Food drive', 'zh-CN');
  expect(zh.done).toContain('按量计费代理的费用上限（$5）');
});
