// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from 'vitest';
import { fileSize, splitBareUrl } from '../src/format.js';

it('shows small files in bytes and larger ones with one decimal', () => {
  expect(fileSize(21)).toBe('21 B');
  expect(fileSize(1158)).toBe('1.1 KB');
  expect(fileSize(2318701)).toBe('2.2 MB');
});

it('ends a bare URL at full-width punctuation', () => {
  expect(splitBareUrl('https://app.synauta.ai，登录已有账号，进入')).toEqual({url: 'https://app.synauta.ai', rest: '，登录已有账号，进入'});
  expect(splitBareUrl('https://example.com/a?b=1')).toBeNull();
  expect(splitBareUrl('测试报告')).toBeNull();
});
