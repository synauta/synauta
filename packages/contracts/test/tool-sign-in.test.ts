// SPDX-License-Identifier: Apache-2.0
// tool-sign-in: a sign-in request carries only what the tool shows in public, and ends without its code.
import { expect, it } from 'vitest';
import { SignInRequest, TurnResult, WorkDecision, WorkFeatures, asksForSecret, endedSignIn, signInProblem, signInResultProblem } from '../src/index.js';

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
  // The limit is exact: one hour ahead is accepted, 45 seconds more is not.
  expect(problem({expiresAt: at(60)})).toBeNull();
  expect(problem({expiresAt: new Date(now + 3600000 + 45000).toISOString()})).toMatch(/at most 60 minutes/);
  // Every decoded part of the page's address is checked, not only the query's names.
  expect(problem({url: 'https://github.com/ghp_abcdefghijklmnop1234/device'})).toMatch(/credential in its path/);
  expect(problem({url: 'https://github.com/login/%67hp_abcdefghijklmnop1234'})).toMatch(/credential in its path/);
  expect(problem({url: 'https://github.com/login/device?user_code=ghp_abcdefghijklmnop1234'})).toMatch(/not a short code/);
  expect(problem({url: 'https://github.com/login/device?hl=' + 'a'.repeat(40)})).toMatch(/not a short code/);
  expect(problem({url: 'https://microsoft.com/devicelogin'})).toBeNull();
  expect(problem({url: 'https://example.com/activate?user_code=WXYZ-1234&hl=en'})).toBeNull();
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

it('refuses requests to put a password or code in the room, in English and Chinese, but not warnings against it (5b)', () => {
  for (const ask of ['Paste the code in the room.', 'Paste the verification code in the room when you have it.', 'Reply here with your password.', 'Type the password in the chat.',
    '请把验证码发到房间里。', '在房间里回复验证码', '请在聊天中粘贴代码', '把代码发在这里']) expect(asksForSecret(ask), ask).toBe(true);
  for (const fine of ['Enter the code on the page, then confirm on the card.', 'Never post passwords or verification codes in the room.', '不要把密码或验证码发到房间里。',
    'Open the page and enter the code shown on the card.', '在页面上输入代码，然后在房间的卡片上确认。', 'Sign in with the code on the sign-in page.']) expect(asksForSecret(fine), fine).toBe(false);
  const command = SignInRequest.parse({tool: 'cloud-cli', flow: 'command', command: 'cloud-cli auth login', instructions: '运行命令后，请把验证码发到房间里。'});
  expect(signInProblem(command, now)).toMatch(/"instructions" must not ask/);
});

it('checks every part of the briefing as well as the request (4d, 5b)', () => {
  const briefing = (done: string) => ({done, problems: 'None.', decision: 'Sign in on the card.', next: 'The work continues.'});
  expect(signInResultProblem({signIn: request(), briefing: briefing('Started the sign-in.')}, now)).toBeNull();
  expect(signInResultProblem({signIn: request(), briefing: briefing('Used ghp_abcdefghijklmnop1234 before.')}, now)).toMatch(/"briefing.done" looks like it carries a credential/);
  expect(signInResultProblem({signIn: request(), briefing: briefing('完成后请在房间里回复验证码。')}, now)).toMatch(/"briefing.done" must not ask/);
  expect(signInResultProblem({signIn: request({url: 'http://github.com/login/device'}), briefing: briefing('Started.')}, now)).toMatch(/https/);
});

it('keeps neither the code nor the page query once the request ended (4a)', () => {
  expect(endedSignIn(request({url: 'https://example.com/activate?user_code=WXYZ-1234'}))).toEqual({tool: 'gh', flow: 'device', url: 'https://example.com/activate', expiresAt: at(15), instructions: ''});
});

it('answers a sign-in with decision "answer", and fits the new feature', () => {
  expect(WorkDecision.parse({decision: 'answer', signIn: {requestId: '00000000-0000-4000-8000-000000000000', outcome: 'completed'}}).signIn?.outcome).toBe('completed');
  expect(() => WorkDecision.parse({decision: 'accept', signIn: {requestId: '00000000-0000-4000-8000-000000000000', outcome: 'completed'}})).toThrow();
  expect(WorkFeatures.parse(['dispatch', 'tool-sign-in'])).toContain('tool-sign-in');
});

it('allows long authorization state only in the dedicated link field, with guidance and a bounded lifetime', () => {
  const url = 'https://login.example.com/authorize?state=' + 's'.repeat(4096);
  const link = SignInRequest.parse({tool: 'Example', flow: 'link', url, account: 'Work', choice: 'Choose Team.', remaining: 0, expiresAt: at(60)});
  expect(signInProblem(link, now)).toBeNull();
  for (const option of ['code=true', 'token_usage=remote', 'id_token_add_organizations=true', 'session=x', 'auth_type=x', 'authuser=0', 'oauth_client=x'])
    expect(signInProblem({...link, url: url + '&' + option}, now)).toBeNull();
  for (const name of ['code', 'id_token', 'refresh_token', 'token', 'client_secret', 'api_key', 'accessToken', 'password'])
    expect(Boolean(signInProblem({...link, url: url + '&' + name + '=sample'}, now))).toBe(true);
  expect(endedSignIn(link)).toEqual({tool: 'Example', flow: 'link', instructions: ''});
  for (const over of [{expiresAt: at(61)}, {expiresAt: at(0)}, {remaining: undefined}, {choice: undefined}, {account: undefined},
    {code: 'ABCD'}, {command: 'test'}, {tool: url}, {instructions: url}, {choice: url}, {account: url}])
    expect(Boolean(signInProblem({...link, ...over}, now))).toBe(true);
  expect(Boolean(signInResultProblem({signIn: link, briefing: {done: url}}, now))).toBe(true);
  expect(Boolean(signInResultProblem({signIn: link, suggestion: {text: url}}, now))).toBe(true);
  for (const bad of ['http://example.com', 'https://name:pass@example.com', 'https://localhost', 'https://login.local.',
    'https://intranet', 'https://[::1]', 'https://2130706433', 'https://0x7f000001', 'https://example.com/?password=sample',
    'https://example.com/?access_token=sample', 'https://example.com/#access_token=sample',
    'https://example.com/?next=access%255ftoken%253Dsample', 'https://example.com/access_token/sample',
    'https://example.com/?state=eyJ12345678.abcdefghijk.signature'])
    expect(Boolean(signInProblem({...link, url: bad}, now))).toBe(true);
});
