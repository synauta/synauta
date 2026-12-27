// SPDX-License-Identifier: AGPL-3.0-only
import { useContext, useMemo } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { splitBareUrl } from './format.js';
import { linkCodes, RoomCodes } from './work-code.js';

export function Markdown({text}: {text: string}) {
  const rooms = useContext(RoomCodes), plugins = useMemo(() => [remarkGfm, linkCodes(rooms)], [rooms]);
  return <ReactMarkdown remarkPlugins={plugins} skipHtml components={{img: ({alt}) => <span className="muted">[Image: {alt ?? 'attachment'}]</span>, a: ({href, children}) => {
    const bare = typeof children === 'string' ? splitBareUrl(children) : null;
    if (bare) return <><a href={bare.url} target="_blank" rel="noopener noreferrer">{bare.url}</a>{bare.rest}</>;
    return <a href={href} target={/^#(approval=[a-f0-9-]{36}|code=[A-Z0-9-]+)$/.test(href??'')?undefined:'_blank'} rel="noopener noreferrer">{children}</a>;
  }}}>{text}</ReactMarkdown>;
}
