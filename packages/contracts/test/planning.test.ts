// SPDX-License-Identifier: Apache-2.0
import { expect, it } from 'vitest';
import { ProposedItem, TurnResult, dependencyCycle, proposalProblem, withoutBriefing } from '../src/index.js';

const participants = [{handle: 'organiser', name: 'Organiser', agent: true, canWork: true}, {handle: 'checker', name: 'Checker', agent: true, canWork: true}, {handle: 'away', name: 'Away', agent: true, canWork: false}];
const item = (key: string, extra: object = {}) => ProposedItem.parse({key, title: `Step ${key}`, brief: 'For the clean-up day.', maker: '@organiser', reviewers: ['checker'], ...extra});

it('checks proposed items against the room and the plan', () => {
  expect(proposalProblem([item('a'), item('b', {dependsOn: ['a', 'kept']})], {participants, existing: ['kept'], room: 2})).toBeNull();
  expect(proposalProblem([item('a'), item('b')], {participants, room: 1})).toBe('too many items: the plan has room for 1 more');
  expect(proposalProblem([item('a'), item('a')], {participants})).toBe('duplicate key "a"');
  expect(proposalProblem([item('a', {maker: 'nobody'})], {participants})).toBe('item "a": unknown participant @nobody');
  expect(proposalProblem([item('a', {reviewers: ['away']})], {participants})).toBe('item "a": @away cannot take work roles in this room');
  expect(proposalProblem([item('a', {reviewers: ['organiser']})], {participants})).toBe('item "a": the maker cannot also review');
  expect(proposalProblem([item('a', {reviewers: ['checker', 'organiser']})], {participants})).toBe('item "a": an item with a maker needs exactly one reviewer');
  expect(proposalProblem([item('a', {maker: null, planFirst: true})], {participants})).toContain('takes no plan gate');
  expect(proposalProblem([item('a', {dependsOn: ['a']})], {participants})).toBe('item "a": depends on itself');
  expect(proposalProblem([item('a', {dependsOn: ['z']})], {participants})).toBe('item "a": depends on unknown item "z"');
  expect(proposalProblem([item('a', {dependsOn: ['c']}), item('b', {dependsOn: ['a']}), item('c', {dependsOn: ['b']})], {participants})).toBe('circular dependency: a -> c -> b -> a');
});

it('finds dependency cycles', () => {
  expect(dependencyCycle([{id: 'x', dependsOn: ['y']}, {id: 'y', dependsOn: []}])).toBeNull();
  expect(dependencyCycle([{id: 'x', dependsOn: ['y']}, {id: 'y', dependsOn: ['x']}])).toEqual(['x', 'y', 'x']);
});

it('passes proposals to agents without the owner\'s briefing', () => {
  const result = TurnResult.parse({type: 'proposal', items: [item('a')], briefing: {done: 'd', problems: 'p', decision: 'c', next: 'n'}});
  expect(TurnResult.parse(withoutBriefing(result))).toMatchObject({type: 'proposal', items: [{key: 'a', maker: 'organiser'}]});
  expect(() => TurnResult.parse({type: 'split', reason: 'Big.', items: [item('a')]})).toThrow();
});
