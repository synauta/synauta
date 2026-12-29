// SPDX-License-Identifier: AGPL-3.0-only
// P2: outcomes, criteria and outputs as the owner sees them.
import { expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { WorkItem, WorkPlan } from '@synauta/contracts';
import { Criteria, OUTCOME, Outputs, PlanInboxItem, WorkInboxItem, outputText, planNeeds, unmetCriteria } from '../src/work.js';

const now = new Date().toISOString();
const criteria = [{criterion: 'Hall booked', status: 'met', reason: 'Confirmation seen.', by: 'reviewer'}, {criterion: 'Flyers printed', status: 'not_checked', reason: 'Not shared.', by: 'reviewer'}] as WorkItem['criteria'];
const item = {id: 'w1', roomId: 'r1', title: 'Book the hall', brief: 'Book it.', acceptance: ['Hall booked', 'Flyers printed'], playbook: 'make_and_review', playbookVersion: 1, makerId: 'm', reviewerIds: ['r'],
  planFirst: false, finishInstruction: null, limits: {rounds: 4, turns: 12, seconds: 10800, costUsd: null}, state: 'waiting_for_you', stage: 'make', round: 1, paused: false,
  pending: {kind: 'blocked', detail: 'The office is closed.'}, used: {turns: 1, seconds: 60, costUsd: 0}, currentParticipantId: null, lastResult: 'blocked', briefing: null, planId: null,
  outcome: 'blocked', criteria, outputs: [], createdAt: now, updatedAt: now} as unknown as WorkItem;

it('names the four outcomes and shows them in the Inbox', () => {
  expect(OUTCOME).toEqual({completed: 'Completed', blocked: 'Blocked', needs_you: 'Needs you', ended_unmet: 'Ended unmet'});
  expect(renderToStaticMarkup(createElement(WorkInboxItem, {item, openWork: () => {}}))).toContain('<span class="work-outcome blocked">Blocked</span>');
  const plan = {id: 'p1', roomId: 'r1', title: 'Fair', goal: '', state: 'done', pending: null, briefing: null, items: [], plannerId: null, planningItemId: null, waitingFor: 'acceptance', outcome: 'needs_you',
    totals: {turns: 0, seconds: 0, costUsd: 0}, createdAt: now, updatedAt: now} as unknown as WorkPlan;
  expect(planNeeds(plan)).toBe('Ready to accept');
  const html = renderToStaticMarkup(createElement(PlanInboxItem, {plan}));
  expect(html).toContain('Needs you');
  expect(html).toContain('Ready to accept');
});

it('lists each criterion with its status and reason, and what an acceptance would mark as met', () => {
  const html = renderToStaticMarkup(createElement(Criteria, {criteria: [...criteria, {criterion: 'Room tidy', status: 'met', reason: 'Accepted by the owner.', by: 'owner'}]}));
  expect(html).toContain('<span class="criterion met">Met</span>');
  expect(html).toContain('<span class="criterion not_checked">Not checked</span>');
  expect(html).toContain('Not shared.');
  expect(html).toContain('by you');
  expect(unmetCriteria(item).map(c => c.criterion)).toEqual(['Flyers printed']);
});

it('links outputs of any kind', () => {
  expect(outputText({kind: 'file', path: '/workspace/report.md', label: 'Report'})).toBe('Report: /workspace/report.md');
  expect(outputText({kind: 'branch', repository: 'example/fair', branch: 'flyers'})).toBe('example/fair · branch flyers');
  const html = renderToStaticMarkup(createElement(Outputs, {outputs: [{kind: 'file', path: '/workspace/report.md'}, {kind: 'link', url: 'https://example.com/flyer', label: 'Flyer'}, {kind: 'attachment', attachmentId: '00000000-0000-4000-8000-000000000001'},
    {kind: 'pull_request', url: 'https://example.com/pr/1'}, {kind: 'commit', repository: 'example/fair', commit: 'abcdef1234567'}]}));
  expect(html).toContain('<code>/workspace/report.md</code>');
  expect(html).toContain('<a href="https://example.com/flyer" target="_blank" rel="noopener noreferrer" class="button">Open Flyer</a>');
  expect(html).toContain('href="/v1/attachments/00000000-0000-4000-8000-000000000001?preview=1"');
  expect(html).toContain('Pull request https://example.com/pr/1');
  expect(html).toContain('example/fair @ abcdef123456');
});

it('leaves a deferred sign-in unopened in the Inbox', () => {
  const signIn = {requestId:'r', tool:'cloud-cli', flow:'device' as const, deferred:true, url:null, code:null, expiresAt:null, computer:null, command:null, instructions:'', expired:false};
  const html = renderToStaticMarkup(createElement(WorkInboxItem, {item:{...item, pending:{kind:'sign_in', detail:'Sign in'}, signIn}, openWork:()=>{}}));
  expect(html).toContain('Ask an advisor');
  expect(html).toContain('Open sign-in for cloud-cli');
  expect(html).not.toMatch(/Expires in|signed in|Copy the code/);
});
