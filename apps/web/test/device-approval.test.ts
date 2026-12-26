// SPDX-License-Identifier: AGPL-3.0-only
// device-approval: the owner approves or denies a computer that ran `connect URL`, sees which computer it is and
// what approving does, can approve it as reconnecting a disconnected computer, and can do so on a phone.
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ModelView, type DeviceRequest } from '@synauta/contracts';
import { ConnectedAgents, DeviceDecision, consequence } from '../src/device.js';
import { ConnectComputer, connectCommand } from '../src/connect.js';

const studio = {id: '00000000-0000-4000-8000-000000000001', name: 'Studio Mac'};
const request: DeviceRequest = {id: '00000000-0000-4000-8000-000000000000', status: 'waiting', expiresAt: '2026-12-20T10:10:00Z', deviceName: 'build-laptop',
  agents: [{localId: '00000000-0000-4000-8000-000000000002', name: 'build-laptop-claude', kind: 'claude'}], fingerprint: 'ABCD-EF01-2345-6789',
  pairingId: null, connectionId: null, reconnects: null, reconnectable: []};
const render = (value: DeviceRequest) => renderToStaticMarkup(createElement(DeviceDecision, {request: value, busy: false, approve: () => {}, reject: () => {}}));

it('shows the computer, its agents, the fingerprint and that a new computer will be connected (2a)', () => {
  const html = render(request);
  expect(html).toContain('Computer: <strong>build-laptop</strong>');
  expect(html).toContain('build-laptop-claude · Claude Code');
  expect(render({...request, agents: [{localId: '00000000-0000-4000-8000-000000000002', name: 'build-laptop-grok', kind: 'grok'}]})).toContain('build-laptop-grok · Grok Build');
  expect(html).toContain('ABCD-EF01-2345-6789');
  expect(html).toContain('Connects a new computer.');
  expect(html).not.toContain('device-choice');
  // Approve waits for the confirmation; deny is always available.
  expect(html).toMatch(/<button class="primary" disabled="">Approve this computer<\/button>/);
  expect(html).toContain('<button>Deny</button>');
});

it('offers the disconnected computers, preselects the one the computer names, and says what reconnecting does (2a, 3b)', () => {
  const html = render({...request, reconnects: studio, reconnectable: [studio, {id: '00000000-0000-4000-8000-000000000003', name: 'Old laptop'}]});
  expect(html).toContain('Is this a new computer, or one you disconnected?');
  expect(html).toMatch(/<input type="radio" name="device-reconnects" checked=""\/>Reconnects Studio Mac \(this computer says it was connected as this one\)/);
  expect(html).toMatch(/<input type="radio" name="device-reconnects"\/>A new computer/);
  expect(html).toContain('Reconnects Studio Mac: this computer takes its place and its old credential stays revoked. The agents listed above keep their places in your rooms; any other agent of Studio Mac stops working in rooms.');
  expect(html).toContain('Approve and reconnect');
  // Without a hint the owner chooses; the default is a new computer.
  expect(render({...request, reconnectable: [studio]})).toMatch(/<input type="radio" name="device-reconnects" checked=""\/>A new computer/);
  expect(consequence({...request, reconnectable: [studio]}, studio.id)).toContain('Reconnects Studio Mac');
  expect(consequence({...request, connectionId: studio.id}, null)).toContain('Adds these agents to build-laptop');
});

it('lays the decision out in one column with large buttons on a phone (2c)', () => {
  const css = readFileSync(new URL('../src/style.css', import.meta.url), 'utf8');
  expect(css).toMatch(/@media \(max-width: 560px\)\{\.pairing-flow \.modal-actions\{flex-direction:column;align-items:stretch\}\.pairing-flow \.modal-actions button\{width:100%;min-height:44px\}\}/);
  expect(css).toMatch(/\.pairing-fingerprint \{[^}]*overflow-wrap: anywhere/);
  expect(css).toMatch(/\.device-choice\{[^}]*min-width:0/);
});

it('adds agents and reconnects with the same connect command, with no setup code (3d, 5b)', () => {
  expect(connectCommand('synauta', "https://example.com")).toBe("synauta connect 'https://example.com'");
  const html = renderToStaticMarkup(createElement(ConnectComputer, {replaces: studio, origin: 'https://example.com'}));
  expect(html).toContain('Connect <strong>Studio Mac</strong> again. The agents you choose again keep their places in your rooms; the ones you leave out stop working in rooms.');
  expect(html).toContain("synauta connect &#x27;https://example.com&#x27;");
  expect(html).toContain('Choose <strong>reconnect</strong> to reuse');
  expect(html).toContain('Choose <strong>Reconnects Studio Mac</strong> there.');
  expect(html).not.toMatch(/--code|setup command|pairing code/i);
});

it('shows an accessible timer, then only renewal after the approval window closes', () => {
  const live = render({...request, approvalExpiresAt: new Date(Date.now()+590000).toISOString()});
  expect(live).toContain('role="timer"');
  expect(live).toContain('Expires in 9 min');
  const expired = render({...request, approvalExpiresAt: new Date(Date.now()-1000).toISOString()});
  expect(expired).toContain('role="status"');
  expect(expired).toContain('Renew approval');
  expect(expired).not.toContain(request.fingerprint);
  expect(expired).not.toContain('Approve this computer');
});

it('says which connected agent cannot reply and what to do, and nothing when all reply', () => {
  const agent = request.agents[0]!;
  const model = ModelView.parse({id: agent.localId, name: agent.name, kind: 'agent', adapter: 'external-agent', executionTarget: 'runner:' + studio.id, providerRef: 'external', model: 'user-owned', enabled: true, available: true});
  const show = (replyCheck: typeof model.replyCheck, available = true) => renderToStaticMarkup(createElement(ConnectedAgents, {request: {...request, status: 'approved'}, models: [{...model, available, replyCheck}]}));
  const checkedAt = '2026-12-20T10:05:00Z';
  for (const available of [true, false]) {
    const failed = show({result: 'sign_in', checkedAt}, available);
    expect(failed).toContain('<strong>Did not reply</strong>'); expect(failed).toContain('not signed in');
    expect(failed).toContain('One agent is connected but cannot reply yet'); expect(failed).not.toContain('<strong>Connected</strong>');
  }
  for (const check of [null, {result: 'replied' as const, checkedAt}]) {
    expect(show(check)).toContain('<strong>Connected</strong>'); expect(show(check)).not.toContain('cannot reply');
    expect(show(check, false)).toContain('Starting…');
  }
});
