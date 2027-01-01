// SPDX-License-Identifier: AGPL-3.0-only
/** An attachment's size as people read it: 21 B, 1.1 KB, 2.2 MB. */
export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}

// Full-width and CJK punctuation (、。，：「」 and the like) never belongs to a bare URL.
const WIDE_PUNCTUATION = /[\u3000-\u303f\uff00-\uffef]/;
/**
 * A bare URL followed directly by Chinese or Japanese text, as in "https://example.com，然后",
 * is linked by GFM up to the next space. Returns the URL part and the text after it, or null
 * when the link text is not such a bare URL.
 */
export function splitBareUrl(text: string): {url: string; rest: string} | null {
  if (!/^https?:\/\//.test(text)) return null;
  const cut = text.search(WIDE_PUNCTUATION);
  if (cut <= 0) return null;
  return {url: text.slice(0, cut), rest: text.slice(cut)};
}

const BROWSERS: Record<string, string> = {'playwright': 'Playwright', 'chrome-devtools': 'Chrome DevTools', 'browsermcp': 'Browser MCP', 'puppeteer': 'Puppeteer'};
/** The agent's own browser tool, as its connector found it (P4). Synauta runs no browser. */
export function browserLabel(browser: {tool: string; visible: boolean | null; persistentProfile: boolean | null} | null | undefined) {
  if (!browser) return 'No browser tool reported';
  const notes = [browser.visible === false ? 'no visible window' : browser.visible ? 'visible window' : null, browser.persistentProfile === false ? 'sign-ins not kept' : browser.persistentProfile ? 'sign-ins kept' : null].filter(Boolean);
  return `Browser: ${BROWSERS[browser.tool] ?? browser.tool}${notes.length ? ` (${notes.join(', ')})` : ''}`;
}
