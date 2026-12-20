// SPDX-License-Identifier: Apache-2.0
// v0.4.2: connector failure reports: documented codes, bounded one-line reasons, sanitizing.
import { expect, it } from 'vitest';
import { FAILURE_CODES, FailureReport, RunEvent, CompletePost, escapeMarkdown, failureLabel, sanitizeFailureReason, sanitizeFailureReport } from '../src/index.js';

it('accepts documented codes with one short line, and nothing else', () => {
  for (const code of FAILURE_CODES) expect(FailureReport.parse({code, reason: 'Short reason'})).toEqual({code, reason: 'Short reason'});
  for (const bad of [{code: 'agent_crashed', reason: 'x'}, {code: 'other', reason: ''}, {code: 'other', reason: '   '}, {code: 'other', reason: 'x'.repeat(161)},
    {code: 'other', reason: 'a\nb'}, {code: 'other', reason: 'a\u2028b'}, {code: 'other', reason: 'a\u202Eb'}, {code: 'other', reason: 'a\u200Bb'}, {code: 'other', reason: 'x', extra: 1}, {code: 'other'}])
    expect(FailureReport.safeParse(bad).success).toBe(false);
  expect(RunEvent.safeParse({type: 'failure_report', report: {code: 'other', reason: 'x'}}).success).toBe(true);
  expect(CompletePost.safeParse({runId: '00000000-0000-4000-8000-000000000000', fencingToken: 1, status: 'failed', failure: {code: 'nope', reason: 'x'}}).success).toBe(false);
});

it('sanitizes untrusted reasons: markup, credentials, URLs, paths, controls and length', () => {
  const clean = sanitizeFailureReason('<script>alert(1)</script> Bearer abc.def ghp_abcdefghijklmnop sk-1234567890abcd api_key=zzz password: hunter2 https://user:pw@example.com/x?token=1 /workspace/someone/project/a.txt C:\\Users\\someone ~/notes \u202Eevil\u0000 ' + 'A'.repeat(40))!;
  expect(clean).not.toMatch(/[<>]|abc\.def|ghp_|sk-1|zzz|hunter2|user:pw|token=1|someone|notes|\u202E|AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/);
  expect(clean.includes(String.fromCharCode(0))).toBe(false);
  expect(clean).toContain('https://example.com [redacted]');
  expect(clean).toContain('[local path]');
  expect([...sanitizeFailureReason('é'.repeat(500))!].length).toBe(160);
  expect(sanitizeFailureReason('word '.repeat(100))!.endsWith('…')).toBe(true);
  expect(sanitizeFailureReason('<>\u0000  ')).toBeNull();
  expect(sanitizeFailureReport({code: 'unknown', reason: 'x'})).toBeNull();
  expect(sanitizeFailureReport({code: 'agent_exited', reason: 'Agent process exited with code 1 during the turn'})).toEqual({code: 'agent_exited', reason: 'Agent process exited with code 1 during the turn'});
});

it('escapes Markdown and labels every code', () => {
  expect(escapeMarkdown('[a](b) ![c](d) *e* _f_ `g` # h | i <j> &k;')).toBe('\\[a\\]\\(b\\) \\!\\[c\\]\\(d\\) \\*e\\* \\_f\\_ \\`g\\` \\# h \\| i \\<j\\> \\&k;');
  for (const code of FAILURE_CODES) expect(failureLabel(code)).not.toBe('');
  expect(failureLabel('unknown')).toBe(failureLabel('other'));
});
