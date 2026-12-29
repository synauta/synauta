// SPDX-License-Identifier: AGPL-3.0-only
// tool-sign-in: the sign-in panel gives the owner the tool's own page and code, or the command and computer, with the
// warning, and stays usable on a phone (one column, large tap targets).
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SIGN_IN_WARNING, SignInPanel, timeLeftText } from '../src/sign-in.js';
import { DecisionCardView } from '../src/decision-card.js';

const now = Date.parse('2026-12-20T10:00:00Z');
const base = {requestId: '00000000-0000-4000-8000-000000000000', tool: 'gh', instructions: 'Approve the GitHub CLI.', computer: 'build-laptop', expired: false};
const device = {...base, flow: 'device' as const, url: 'https://github.com/login/device', code: 'WXYZ-1234', expiresAt: '2026-12-20T10:04:05Z', command: null};

it('shows the tool, the computer, the page in a new tab, the code to copy, the time left and the warning (2c)', () => {
  const html = renderToStaticMarkup(createElement(SignInPanel, {signIn: device, now}));
  expect(html).toContain('<strong>gh</strong> on <strong>build-laptop</strong>');
  expect(html).toMatch(/<a class="sign-in-open button primary" href="https:\/\/github.com\/login\/device" target="_blank" rel="noopener noreferrer">Open sign-in page<\/a>/);
  expect(html).toContain('<code class="sign-in-code">WXYZ-1234</code>');
  expect(html).toContain('aria-label="Copy the code"');
  expect(html).toContain('role="timer"');
  expect(html).toContain('Expires in 4 min 05 s');
  expect(html).toContain(SIGN_IN_WARNING);
  expect(html).not.toContain('<textarea');
});

it('hides the page and code once expired, and asks for a new code (3a)', () => {
  const html = renderToStaticMarkup(createElement(SignInPanel, {signIn: device, now: now + 5 * 60000}));
  expect(html).toContain('Sign-in expired.');
  expect(html).not.toContain('WXYZ-1234');
  expect(html).not.toContain('Open sign-in page');
  expect(timeLeftText('2026-12-20T10:00:30Z', now)).toBe('30 s');
  expect(timeLeftText('2026-12-20T09:59:00Z', now)).toBeNull();
});

it('shows the command and the computer to run it on, with the warning (5a, 5c)', () => {
  const html = renderToStaticMarkup(createElement(SignInPanel, {signIn: {...base, flow: 'command', url: null, code: null, expiresAt: null, command: 'cloud-cli auth login'}, now}));
  expect(html).toContain('Run this on <strong>build-laptop</strong>');
  expect(html).toContain('<code>cloud-cli auth login</code>');
  expect(html).toContain('aria-label="Copy the command"');
  expect(html).toContain(SIGN_IN_WARNING);
});

it('renders the sign-in options as buttons that need no note', () => {
  const card = {question: 'gh on build-laptop needs you to sign in.', recommendation: SIGN_IN_WARNING, byDefault: null, options: [
    {action: 'signed_in' as const, label: 'I\'ve signed in', leadsTo: 'The agent continues.'}, {action: 'decline_sign_in' as const, label: 'I can\'t sign in', leadsTo: 'The agent continues without it.'},
    {action: 'renew_sign_in' as const, label: 'Ask for a new code', leadsTo: 'A new request.'}, {action: 'stop' as const, label: 'Stop', leadsTo: 'The work ends.'}]};
  const html = renderToStaticMarkup(createElement(DecisionCardView, {card, busy: false, note: '', choose: () => {}}));
  expect(html).toContain('>I&#x27;ve signed in</button>');
  expect(html).not.toContain('Write a note first');
});

it('lays the card out in one column with 44px tap targets on a phone (2c)', () => {
  const css = readFileSync(new URL('../src/style.css', import.meta.url), 'utf8');
  const phone = css.match(/@media \(max-width:600px\)\{\.sign-in-open[^\n]*/)?.[0] ?? '';
  expect(phone).toContain('.decision-options li{flex-direction:column;align-items:stretch}');
  expect(phone).toContain('.decision-options button{min-width:0;width:100%;min-height:44px}');
  expect(css).toContain('.sign-in-copy{min-height:44px;min-width:72px}');
  expect(css).toMatch(/\.sign-in-open\{[^}]*min-height:44px/);
});

it('shows the full host above the button with directions, no copy or stored href, and hides it on expiry', () => {
  const signIn = {...device, itemId: 'item', flow: 'link' as const, host: 'accounts.login.example.com', account: 'Work', choice: 'Select Team.', remaining: 2, url: null, code: null};
  const panel = (time: number) => renderToStaticMarkup(createElement(SignInPanel, {signIn, now: time}));
  expect(panel(now)).toMatch(/Use Work.*Select Team.*after this one: 2.*accounts\.login\.example\.com.*Open sign-in page/);
  expect(panel(now)).not.toMatch(/href=|Copy|textarea/);
  expect(panel(now + 300000)).not.toMatch(/Open sign-in page|accounts\.login/);
});
