// SPDX-License-Identifier: AGPL-3.0-only
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { Markdown } from '../src/markdown.js';
import { codesIn, RoomCodes } from '../src/work-code.js';
import { destination } from '../src/work-navigation.js';

const rooms = new Set(['WEB', 'TF2']);
it('links the codes of the owner\'s rooms in a message, and nothing else', () => {
  expect(codesIn('WEB-23 waits for TF2-P1, not UTF-8.', rooms)).toEqual([{code: 'WEB-23'}, ' waits for ', {code: 'TF2-P1'}, ', not UTF-8.']);
  expect(codesIn('\u8bf7\u770bWEB-23\u3002', rooms)).toEqual(['\u8bf7\u770b', {code: 'WEB-23'}, '\u3002']);
  expect(codesIn('MYWEB-2 WEB-23x WEB-2-1 a/WEB-3 WEB-1.5', rooms)).toEqual(['MYWEB-2 WEB-23x WEB-2-1 a/WEB-3 WEB-1.5']);
  const html = renderToStaticMarkup(createElement(RoomCodes.Provider, {value: rooms}, createElement(Markdown, {text: 'See **WEB-23** and `WEB-24`.'})));
  expect(html).toMatch(/<strong><a href="#code=WEB-23"[^>]*>WEB-23<\/a><\/strong>/); expect(html).toContain('<code>WEB-24</code>');
  expect(destination('#code=WEB-23')).toEqual({kind: 'code', id: 'WEB-23'});
});
