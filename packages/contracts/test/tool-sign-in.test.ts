// SPDX-License-Identifier: Apache-2.0
// tool-sign-in: a sign-in request carries only what the tool shows in public, and ends without its code.
import { expect, it } from 'vitest';
import { SignInRequest, TurnResult, WorkDecision, WorkFeatures, endedSignIn, signInProblem } from '../src/index.js';

const now = Date.parse('2026-12-20T10:00:00Z');
const at = (minutes: number) => new Date(now + minutes * 60000).toISOString();
const request = (over: object = {}) => SignInRequest.parse({tool: 'gh', flow: 'device', url: 'https://github.com/login/device', code: 'WXYZ-1234', expiresAt: at(15), ...over});

it('accepts device, browser and command requests (1a)', () => {
  expect(signInProblem(request(), now)).toBeNull();
  expect(signInProblem(request({url: 'https://example.com/activate?user_code=WXYZ-1234'}), now)).toBeNull();
  expect(signInProblem(request({flow: 'browser', code: undefined}), now)).toBeNull();
  expect(signInProblem(SignInRequest.parse({tool: 'cloud-cli', flow: 'command', command: 'cloud-cli auth login --device', instructions: 'Choose the work account.'}), now)).toBeNull();
  expect(TurnResult.parse({type: 'sign_in', signIn: {tool: 'gh', flow: 'browser', url: 'https://example.com/login', expiresAt: at(5)}}).type).toBe('sign_in');
});

it('refuses links, codes and expiries a tool would not show in public (1b)', () => {
  const problem = (over: object) => signInProblem(request(over), now);
  expect(problem({url: 'http://github.com/login/device'})).toMatch(/https/);
  expect(problem({url: 'https://user:secret@github.com/login/device'})).toMatch(/user name or password/);
  expect(problem({url: 'https://github.com/login/device#access_token=abc'})).toMatch(/fragment/);
  expect(problem({url: 'https://github.com/login/device?access_token=abc'})).toMatch(/only carry the user code/);
  expect(problem({url: 'https://github.com/login/device?token=abc'})).toMatch(/only carry the user code/);
  expect(problem({url: 'https://example.com/callback?code=abc&state=xyz'})).toMatch(/only carry the user code/);
  expect(problem({code: 'has spaces'})).toMatch(/4 to 32/);
  expect(() => request({code: 'X'.repeat(33)})).toThrow();
  expect(problem({code: undefined})).toMatch(/gives the code/);
  expect(problem({expiresAt: undefined})).toMatch(/expires/);
  expect(problem({expiresAt: at(-1)})).toMatch(/has passed/);
  expect(problem({expiresAt: at(120)})).toMatch(/at most 60 minutes/);
  expect(signInProblem(SignInRequest.parse({tool: 'cli', flow: 'command', command: 'cli login', url: 'https://example.com'}), now)).toMatch(/no "url"/);
  expect(signInProblem(SignInRequest.parse({tool: 'cli', flow: 'command', command: 'cli login\nrm -rf x'}), now)).toMatch(/one line/);
});

it('refuses anything that looks like a credential, and instructions that ask for a secret in the room (4d, 5b)', () => {
  const problem = (over: object) => signInProblem(request(over), now);
  expect(problem({instructions: 'Use ghp_abcdefghijklmnop1234 if asked.'})).toMatch(/credential/);
  expect(problem({instructions: 'Bearer abc.def'})).toMatch(/credential/);
  expect(problem({instructions: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.sig'})).toMatch(/credential/);
  expect(problem({instructions: 'password=hunter2'})).toMatch(/credential/);
  expect(problem({instructions: 'A'.repeat(48)})).toMatch(/credential/);
  expect(signInProblem(SignInRequest.parse({tool: 'cli', flow: 'command', command: 'cli login --token sk-abcdefghijklmnop'}), now)).toMatch(/credential/);
  expect(problem({instructions: 'Paste the verification code in the room when you have it.'})).toMatch(/must not ask/);
  expect(problem({instructions: 'Reply here with your password.'})).toMatch(/must not ask/);
  expect(problem({instructions: 'Enter the code on the page, then confirm on the card.'})).toBeNull();
});

it('keeps neither the code nor the page query once the request ended (4a)', () => {
  expect(endedSignIn(request({url: 'https://example.com/activate?user_code=WXYZ-1234'}))).toEqual({tool: 'gh', flow: 'device', url: 'https://example.com/activate', expiresAt: at(15), instructions: ''});
});

it('answers a sign-in with decision "answer", and fits the new feature', () => {
  expect(WorkDecision.parse({decision: 'answer', signIn: {requestId: '00000000-0000-4000-8000-000000000000', outcome: 'completed'}}).signIn?.outcome).toBe('completed');
  expect(() => WorkDecision.parse({decision: 'accept', signIn: {requestId: '00000000-0000-4000-8000-000000000000', outcome: 'completed'}})).toThrow();
  expect(WorkFeatures.parse(['dispatch', 'tool-sign-in'])).toContain('tool-sign-in');
});
