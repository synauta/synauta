// SPDX-License-Identifier: AGPL-3.0-only
// The approval page of an MCP client: the owner decides by the site that receives the access, not by the name.
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { McpClient } from '../src/access.js';

const render = (name: string, redirect: string) => renderToStaticMarkup(createElement(McpClient, {name, redirect}));
const site = (host: string) => `<p class="mcp-host"><strong><bdi dir="ltr">${host}</bdi></strong></p>`;

it('shows the site and the address before the name, and marks the name as unverified', () => {
  const html = render('Synauta Official (Verified)', 'https://client.example.invalid/return?test=1');
  const order = [site('client.example.invalid'), 'https://client.example.invalid/return?test=1', 'Synauta Official (Verified)', '>unverified</span>', 'Synauta has not checked this one.'].map(part => html.indexOf(part));
  expect(order).not.toContain(-1);
  expect(order).toEqual([...order].sort((a, b) => a - b));
});

it('sets the exact site apart from a long lookalike address', () => {
  const host = 'trusted.example.' + 'secure-login.'.repeat(12) + 'other.example.invalid';
  const html = render('Trusted', `https://${host}/${'a'.repeat(900)}`);
  expect(html).toContain(site(host));
  // The same name in the path, and a port, are not taken for the site.
  expect(render('Trusted', 'https://other.example.invalid:8443/https://trusted.example/return')).toContain(site('other.example.invalid:8443'));
  const css = readFileSync(new URL('../src/style.css', import.meta.url), 'utf8');
  expect(css).toMatch(/\.mcp-address \{[^}]*max-height: 4\.5rem; overflow-y: auto/);
  expect(css).toMatch(/\.mcp-destination \{ overflow-wrap: anywhere/);
});

it('shows a name as text only, kept apart from its surroundings', () => {
  expect(render('<b>Trusted</b>', 'http://127.0.0.1:9000/return')).toContain('<strong><bdi>&lt;b&gt;Trusted&lt;/b&gt;</bdi></strong>');
});
