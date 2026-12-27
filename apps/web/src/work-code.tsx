// SPDX-License-Identifier: AGPL-3.0-only
// The codes of rooms, plans and work items ("WEB-23") as the pages show and link them.
import { createContext } from 'react';

/** The codes of the owner's rooms: only these become links, so "UTF-8" in a message stays text. */
export const RoomCodes = createContext<ReadonlySet<string>>(new Set());
export const codeHash = (code: string) => '#code=' + code.toUpperCase().replace(/\s*Q\d+$/, '');
/** The code in front of a title. */
export const Code = ({code}: {code: string | null | undefined}) => code ? <><span className="work-code">{code}</span> </> : null;

const IN_TEXT = /(?<![A-Za-z0-9_/#.-])([A-Z][A-Z0-9]{1,4})-(P?[1-9][0-9]{0,8})(?![A-Za-z0-9_-]|\.[0-9])/g;
export function codesIn(text: string, rooms: ReadonlySet<string>): (string | {code: string})[] {
  const parts: (string | {code: string})[] = [];
  let from = 0;
  for (const found of text.matchAll(IN_TEXT)) {
    if (!rooms.has(found[1]!)) continue;
    if (found.index > from) parts.push(text.slice(from, found.index));
    parts.push({code: found[0]});
    from = found.index + found[0].length;
  }
  if (from < text.length) parts.push(text.slice(from));
  return parts;
}
type Node = {type: string; value?: string; url?: string; children?: Node[]};
/** Makes the codes in a message links. Text in links and in code stays as it is. */
export const linkCodes = (rooms: ReadonlySet<string>) => () => (tree: Node) => {
  const visit = (node: Node) => {
    if (!node.children || node.type === 'link' || node.type === 'linkReference') return;
    node.children = node.children.flatMap(child => {
      if (child.type !== 'text') { visit(child); return [child]; }
      return codesIn(child.value ?? '', rooms).map((part): Node => typeof part === 'string' ? {type: 'text', value: part}
        : {type: 'link', url: codeHash(part.code), children: [{type: 'text', value: part.code}]});
    });
  };
  if (rooms.size) visit(tree);
};
