// SPDX-License-Identifier: Apache-2.0
import { expect, it } from 'vitest';
import { TurnResult, WorkDecision, answerByNumber, readyAnswersProblem, readyQuestion, withoutAnswers } from '../src/index.js';

const agree = {label: 'Agree', text: 'Agreed. Push work/example and open one pull request into next.', recommended: true}, wait = {label: 'Do not push yet', text: 'Do not push. Hand in the commit.'};
const parts = (over: object = {}) => ({ask: 'May I push the branch?', answers: [agree, wait], ...over});
const result = (type: 'question' | 'blocked', over: object = {}) => ({type, ...type === 'question' ? {question: 'The branch is ready.'} : {reason: 'The branch is ready.', needed: 'A decision.'}, ...parts(over)});

it('takes one to three answers with a question or a blocker, and says what to correct', () => {
  for (const type of ['question', 'blocked'] as const) {
    const problem = (over: object, language = 'en') => readyAnswersProblem(TurnResult.parse(result(type, over)) as never, language);
    expect(problem({})).toBeNull();
    expect(problem({answers: undefined})).toContain('add "answers"');
    expect(problem({ask: undefined})).toContain('add "ask"');
    expect(problem({ask: 'May I push? And may I merge?'})).toContain('one sentence');
    expect(problem({ask: '可以推送分支吗？可以合并吗？'}, 'zh-CN')).toContain('one sentence');
    expect(problem({answers: [agree, {...wait, recommended: true}]})).toContain('at most one');
    expect(problem({answers: [agree, {...wait, label: 'agree'}]})).toContain('differ');
    expect(problem({answers: [agree, {...wait, text: agree.text}]})).toContain('differ');
    const four = [1, 2, 3, 4].map(n => ({label: `Choice ${n}`, text: `Take choice ${n}.`}));
    for (const answers of [[], four, 'Agree', [{label: 'Agree'}], [{label: ' ', text: 'x'}], [{label: 'Agree', text: ''}], [{...agree, label: 'x'.repeat(61)}], [{...agree, permission: true}]]) expect(TurnResult.safeParse(result(type, {answers})).success).toBe(false);
    expect(TurnResult.safeParse(result(type, {answers: four.slice(1)})).success).toBe(true);
    expect(withoutAnswers(TurnResult.parse(result(type)))).not.toHaveProperty('answers');
  }
});

it('has exactly the two prerequisite answers when the owner acts first, in the briefing language', () => {
  const steps = ['Open https://example.com and sign in.'], two = (a: string, b: string) => ({steps, answers: [{label: a, text: 'It is done. Go on.'}, {label: b, text: 'I cannot do it. Go on without it.'}]});
  const problem = (over: object, language: string) => readyAnswersProblem(TurnResult.parse(result('question', over)) as never, language);
  expect(problem(two('Done', 'I cannot do this'), 'en')).toBeNull();
  expect(problem(two('已完成', '我做不到'), 'zh-CN')).toBeNull();
  expect(problem(two('Fertig', 'Das kann ich nicht'), 'de')).toBeNull();
  expect(problem(two('I cannot do this', 'Done'), 'en')).toContain('"Done" and "I cannot do this"');
  expect(problem({steps}, 'de')).toBeNull();
  expect(problem({steps, answers: [agree]}, 'de')).toContain('exactly two');
});

it('keeps personal links and secrets out of every part of a question', () => {
  const personal = ['https://login.example.com/start?state=synthetic', 'https://user:synthetic@example.com/', `https://login.example.com/${'synthetic'.repeat(6)}`, 'https://example.com/#synthetic',
    'https://login.example.com/magic/3f2b8c1e-5d4a-4c6b-9e7f-0a1b2c3d4e5f', 'https://example.com/app/3f2b8c1e-5d4a-4c6b-9e7f-0a1b2c3d4e5f', 'https://example.com/%33f2b8c1e-5d4a-4c6b-9e7f-0a1b2c3d4e5f', 'https://example.com/s/a1b2c3d4e5f6a7b8c9',
    'https://example.com/magic/abc', 'https://login.example.com/abc', 'login.example.com/magic/abc', 'https://example.com/magic/abc，然后继续', 'https://github.com/login/device'];
  for (const url of personal) for (const over of [{ask: `May I open ${url}`}, {answers: [{label: 'Agree', text: `Open ${url} now.`}]}, {steps: [`Open ${url}`], answers: [{label: 'Done', text: 'Done it.'}, {label: 'I cannot do this', text: 'I cannot.'}]}])
    expect(readyAnswersProblem(TurnResult.parse(result('question', over)) as never, 'en')).toContain('personal link');
  expect(readyAnswersProblem(TurnResult.parse(result('question', {answers: [{label: 'Agree', text: 'Paste the code in the room.'}]})) as never, 'en')).toContain('must not ask');
  for (const url of ['https://github.com/example/auth/pull/156', 'https://github.com/example/app/tree/work/login/form', 'https://github.com/example/app/compare/next...work/b7-answers', 'https://github.com/example/app/actions/runs/52440243585/job/162228038182', 'https://example.com', 'https://example.com/login', 'https://login.example.com', 'https://example.com/settings。', 'src/auth/login.ts', 'docs/v0.4.5/sign-in.md'])
    expect(readyAnswersProblem(TurnResult.parse(result('question', {answers: [{label: 'Agree', text: `See ${url}`}]})) as never, 'en'), url).toBeNull();
  // A pull request, a branch and a full commit are ordinary.
  expect(readyAnswersProblem(TurnResult.parse(result('question', {answers: [{label: 'Merge', text: `Merge https://github.com/example/app/commit/${'a1'.repeat(20)} from work/example.`}]})) as never, 'en')).toBeNull();
});

it('gives every client the same numbered answers and one way to send them', () => {
  const answers = [{number: 1, ...agree}, {number: 2, ...wait, recommended: false}], decisionId = '6a3f1a52-8f0e-4d5a-9a51-0f1f6f5b7c11';
  const asked = readyQuestion({decision: {decisionId, question: 'May I push?', answers}});
  expect(asked).toEqual({decisionId, question: 'May I push?', steps: [], answers});
  expect(answerByNumber(asked, 2)).toEqual({decision: 'answer', decisionId, answer: 2});
  for (const number of [0, 3, -1, 1.5, NaN]) expect(answerByNumber(asked, number)).toBeNull();
  expect(readyQuestion({decision: {decisionId, question: 'Missed step'}})).toBeNull();
  expect(answerByNumber(null, 1)).toBeNull();
  expect(WorkDecision.safeParse(answerByNumber(asked, 1)).success).toBe(true);
  // A number stands alone: for the wait it was seen on, and never beside other text or another decision.
  for (const wrong of [{decisionId: undefined}, {note: 'Also merge.'}, {decision: 'accept'}, {decision: 'ask_again'}, {answer: 4}, {answer: '1'}, {signIn: {requestId: decisionId, outcome: 'completed'}}]) expect(WorkDecision.safeParse({...answerByNumber(asked, 1), ...wrong}).success).toBe(false);
});
