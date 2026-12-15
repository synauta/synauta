// SPDX-License-Identifier: AGPL-3.0-only
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { splitBareUrl } from './format.js';

export function Markdown({text}: {text: string}) {
  return <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml components={{img: ({alt}) => <span className="muted">[Image: {alt ?? 'attachment'}]</span>, a: ({href, children}) => {
    const bare = typeof children === 'string' ? splitBareUrl(children) : null;
    if (bare) return <><a href={bare.url} target="_blank" rel="noopener noreferrer">{bare.url}</a>{bare.rest}</>;
    return <a href={href} target={/^#approval=[a-f0-9-]{36}$/.test(href??'')?undefined:'_blank'} rel="noopener noreferrer">{children}</a>;
  }}}>{text}</ReactMarkdown>;
}
