// SPDX-License-Identifier: AGPL-3.0-only
// A small TOML reader for agent settings files (P4). It reads tables, dotted and quoted keys, comments,
// strings, arrays and inline tables into plain values; numbers and dates stay text. Arrays of tables are
// read as lists. It never evaluates anything and throws on input it cannot read.

type Value = string | boolean | Value[] | {[key: string]: Value};
type Table = {[key: string]: Value};

export class TomlError extends Error {}

/** A table with no inherited keys: a key such as `constructor` or `__proto__` is just a key. */
const dictionary = (): Table => Object.create(null) as Table;
const own = (t: Table, k: string) => Object.prototype.hasOwnProperty.call(t, k) ? t[k] : undefined;

export function parseToml(text: string): Table {
  const root: Table = dictionary();
  let i = 0, current: Table = root;
  const peek = () => text[i] ?? '';
  const fail = (what: string): never => { throw new TomlError(`${what} at offset ${i}`); };
  const space = () => { while (peek() === ' ' || peek() === '\t') i++; };
  const comment = () => { if (peek() === '#') while (i < text.length && peek() !== '\n') i++; };
  /** Spaces, newlines and comments, as allowed inside arrays. */
  const blank = () => { for (;;) { space(); comment(); if (peek() === '\n' || peek() === '\r') { i++; continue; } return; } };
  const endOfLine = () => { space(); comment(); if (peek() === '\r') i++; if (i < text.length && peek() !== '\n') fail('Expected the end of the line'); i++; };

  function basic(): string {
    if (text.startsWith('"""', i)) {
      i += 3; if (peek() === '\r') i++; if (peek() === '\n') i++;
      let out = '';
      for (;;) {
        if (i >= text.length) fail('Unterminated string');
        if (text.startsWith('"""', i)) { i += 3; while (peek() === '"') { out += '"'; i++; } return out; }
        if (peek() === '\\') { const next = text[i + 1]; if (next === '\n' || next === '\r' || next === ' ' || next === '\t') { i++; while (/[\s]/.test(peek())) i++; continue; } out += escape(); continue; }
        out += text[i++];
      }
    }
    i++;
    let out = '';
    for (;;) {
      const c = peek();
      if (!c || c === '\n') fail('Unterminated string');
      if (c === '"') { i++; return out; }
      if (c === '\\') { out += escape(); continue; }
      out += c; i++;
    }
  }
  function escape(): string {
    const c = text[i + 1]; i += 2;
    const simple: Record<string, string> = {b: '\b', t: '\t', n: '\n', f: '\f', r: '\r', '"': '"', '\\': '\\', e: '\x1b'};
    if (c && c in simple) return simple[c]!;
    if (c === 'u' || c === 'U') { const n = c === 'u' ? 4 : 8; const hex = text.slice(i, i + n); if (!/^[0-9a-fA-F]+$/.test(hex) || hex.length !== n) fail('Bad escape'); i += n; return String.fromCodePoint(parseInt(hex, 16)); }
    return fail('Bad escape');
  }
  function literal(): string {
    if (text.startsWith("'''", i)) {
      i += 3; if (peek() === '\r') i++; if (peek() === '\n') i++;
      const end = text.indexOf("'''", i); if (end < 0) fail('Unterminated string');
      let stop = end + 3; while (text[stop] === "'") stop++;
      const out = text.slice(i, stop - 3); i = stop; return out;
    }
    i++;
    const end = text.indexOf("'", i), line = text.indexOf('\n', i);
    if (end < 0 || (line >= 0 && line < end)) fail('Unterminated string');
    const out = text.slice(i, end); i = end + 1; return out;
  }
  function key(): string[] {
    const parts: string[] = [];
    for (;;) {
      space();
      if (peek() === '"') parts.push(basic());
      else if (peek() === "'") parts.push(literal());
      else { const m = /^[A-Za-z0-9_-]+/.exec(text.slice(i)); if (!m) fail('Expected a key'); parts.push(m![0]); i += m![0].length; }
      space();
      if (peek() !== '.') return parts;
      i++;
    }
  }
  function value(): Value {
    const c = peek();
    if (c === '"') return basic();
    if (c === "'") return literal();
    if (c === '[') {
      i++; const list: Value[] = [];
      for (;;) { blank(); if (peek() === ']') { i++; return list; } list.push(value()); blank(); if (peek() === ',') { i++; continue; } if (peek() === ']') { i++; return list; } fail('Expected , or ]'); }
    }
    if (c === '{') {
      i++; const table: Table = dictionary(); space();
      if (peek() === '}') { i++; return table; }
      for (;;) { const k = key(); space(); if (peek() !== '=') fail('Expected ='); i++; space(); assign(table, k, value()); space(); if (peek() === ',') { i++; continue; } if (peek() === '}') { i++; return table; } fail('Expected , or }'); }
    }
    const m = /^[^\s,\]}#]+/.exec(text.slice(i)); if (!m) fail('Expected a value');
    i += m![0].length;
    return m![0] === 'true' ? true : m![0] === 'false' ? false : m![0];
  }
  function table(at: Table, path: string[], list = false): Table {
    let t = at;
    path.forEach((part, n) => {
      const last = n === path.length - 1;
      let next = own(t, part);
      if (last && list) { const arr = Array.isArray(next) ? next : (t[part] = []) as Value[]; const fresh: Table = dictionary(); arr.push(fresh); next = fresh; }
      else if (Array.isArray(next)) next = next[next.length - 1];
      else if (next === undefined) next = t[part] = dictionary();
      if (!next || typeof next !== 'object' || Array.isArray(next)) fail('Key is not a table');
      t = next as Table;
    });
    return t;
  }
  function assign(at: Table, path: string[], v: Value) {
    const t = table(at, path.slice(0, -1));
    t[path[path.length - 1]!] = v;
  }

  while (i < text.length) {
    blank();
    if (i >= text.length) break;
    if (peek() === '[') {
      const list = text[i + 1] === '[';
      i += list ? 2 : 1;
      const path = key();
      if (peek() !== ']' || (list && text[i + 1] !== ']')) fail('Expected ]');
      i += list ? 2 : 1;
      current = table(root, path, list);
      endOfLine();
      continue;
    }
    const k = key(); space();
    if (peek() !== '=') fail('Expected =');
    i++; space();
    assign(current, k, value());
    endOfLine();
  }
  return root;
}
