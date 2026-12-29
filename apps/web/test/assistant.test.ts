// SPDX-License-Identifier: AGPL-3.0-only
// v0.4.4: what the owner sees of an assistant: its rooms and permissions, and that it acted.
import { expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AssistantFields, AssistantLimits, LoginApproval, loginCommand } from '../src/access.js';
import { AssistantSetup } from '../src/agent-directory.js';
import { ActedBy, OwnerName } from '../src/acted-by.js';
import { AssistantEvents, Criteria, PlanEvents } from '../src/work.js';

const actor = {kind: 'assistant' as const, id: '00000000-0000-4000-8000-000000000001', name: 'Hermes'};
const text = (html: string) => html.replace(/<[^>]+>/g, '');
const at = '2026-12-25T09:00:00.000Z';
const as = (node: Parameters<typeof renderToStaticMarkup>[0]) => text(renderToStaticMarkup(createElement(OwnerName.Provider, {value: 'Sam'}, node)));

it('says what an assistant can and never can do', () => {
  const html = text(renderToStaticMarkup(createElement(AssistantLimits)));
  expect(html).toMatch(/In the rooms you choose, it can.*It can never.*approve a step.*raise a time or cost limit.*publish, deploy, delete, spend/);
});
it('offers the rooms with none chosen and all permissions off; an archived room only when it already has it', () => {
  const rooms = [{id: 'a', title: 'Garden', status: 'active' as const}, {id: 'b', title: 'Old', status: 'archived' as const}];
  const show = (value: {rooms: string[]; startPlans: boolean; acceptWork: boolean}, offered = rooms) => renderToStaticMarkup(createElement(AssistantFields, {rooms: offered, value, disabled: false, change: () => {}}));
  const fresh = show({rooms: [], startPlans: false, acceptWork: false});
  expect(fresh).not.toContain('checked'); expect(fresh.match(/type="checkbox"/g)).toHaveLength(4); expect(fresh).toContain('Create rooms'); expect(fresh).not.toContain('Old');
  expect(show({rooms: ['b'], startPlans: true, acceptWork: false})).toContain('Old (archived)');
  expect(show({rooms: ['b'], startPlans: true, acceptWork: false}).match(/checked/g)).toHaveLength(2);
  expect(show({rooms: [], startPlans: false, acceptWork: false}, [])).toContain('You have no rooms yet');
});
it('starts a new form for each sign-in request, so no choice or confirmation carries over', () => {
  const form = (id: string) => LoginApproval({id, done: () => {}, openAccess: () => {}});
  expect(form('a').key).toBe('a'); expect(form('b').key).toBe('b');
});
it('gives the command that signs an assistant in', () => {
  expect(loginCommand('synauta', 'https://rooms.example.invalid')).toBe("synauta login 'https://rooms.example.invalid' --assistant");
});
it('shows the setup command for the owner\'s assistant with a copy button', () => {
  const html = renderToStaticMarkup(createElement(AssistantSetup, {command: 'synauta', origin: 'https://rooms.example.invalid'}));
  expect(html).toContain('<summary>Let your assistant use Synauta</summary>'); expect(html).toContain('Copy setup command</button>');
  expect(text(html)).toContain('synauta assistant setup &#x27;https://rooms.example.invalid&#x27;'); expect(text(html)).toContain('share one sign-in');
});
it('names the assistant and the owner, and leaves the owner\'s own work as before', () => {
  expect(as(createElement(ActedBy, {actor}))).toBe('by Hermes for Sam');
  const events = [{id: '1', type: 'created', detail: {items: ['One']}, createdAt: at}, {id: '2', type: 'item_added', detail: {title: 'Two'}, actor, createdAt: at}, {id: '3', type: 'started', detail: {itemIds: ['x']}, actor, createdAt: at}];
  const history = as(createElement(PlanEvents, {events, plan: {items: [{id: 'x', code: 'WEB-1', position: 1, spec: {title: 'One'}}]} as unknown as Parameters<typeof PlanEvents>[0]['plan']}));
  expect(history).toMatch(/^Items started: WEB-1 Oneby Hermes for Sam.*Item added: Twoby Hermes for Sam.*Plan createdby you/s);
  const item = (list: Parameters<typeof AssistantEvents>[0]['events']) => as(createElement(AssistantEvents, {events: list, name: () => 'Codex'}));
  expect(item([{id: '1', type: 'decision', detail: {decision: 'accept'}, actor, createdAt: at}, {id: '2', type: 'reassigned', detail: {role: 'maker', participantId: 'p'}, actor, createdAt: at}])).toMatch(/Accepted by Hermes for Sam.*Made Codex the maker by Hermes for Sam/);
  expect(item([{id: '1', type: 'paused', detail: {}, createdAt: at}, {id: '2', type: 'note', detail: {note: 'n'}, actor, createdAt: at}])).toBe('');
  const criteria = (by?: typeof actor) => as(createElement(Criteria, {criteria: [{criterion: 'Works', status: 'met', reason: 'r', by: 'owner', ...by ? {actor: by} : {}}]}));
  expect(criteria(actor)).toContain('Met by Hermes for Sam'); expect(criteria()).toContain('Met by you');
});
