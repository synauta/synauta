// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from 'vitest';
import { askedOf, recommendationIn } from '../../src/ready-answers.js';

it('finds a recommendation only where an agent makes one', () => {
  expect(recommendationIn(['Two ways are open. I recommend the park. Which one?'])).toBe('I recommend the park.');
  expect(recommendationIn(['两种方式都可以。建议先发布草稿。'])).toBe('建议先发布草稿。');
  for (const text of ['Which day?', 'I do not recommend the park.', 'I have no recommendation.', 'Do you recommend the park?', '不建议现在发布。', '没有推荐。', '']) expect(recommendationIn([text])).toBeNull();
});
it('offers one answer for a connector without answers, and never one that quotes a personal link or a secret', () => {
  const question = (text: string) => askedOf({type: 'question', question: text, options: []}, 'en');
  expect(question('I recommend Saturday. Which day?')).toEqual({answers: [{label: 'Continue as you recommend', text: 'Continue as you recommend: “I recommend Saturday.”', recommended: false}]});
  expect(askedOf({type: 'blocked', reason: '缺少场地。', needed: '建议使用公园。'}, 'zh-CN')).toEqual({answers: [{label: '按你的建议继续', text: '按你的建议继续：“建议使用公园。”', recommended: false}]});
  for (const text of ['Which day?', 'I recommend https://login.example.com/start?state=synthetic now.', 'I recommend https://login.example.com/magic/3f2b8c1e-5d4a-4c6b-9e7f-0a1b2c3d4e5f now.', 'I recommend that you paste the code in the room.']) expect(question(text)).toEqual({});
});
