// SPDX-License-Identifier: AGPL-3.0-only
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

export function Markdown({text}: {text: string}) {
  return <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml components={{img: ({alt}) => <span className="muted">[Image: {alt ?? 'attachment'}]</span>, a: ({href, children}) => <a href={href} target={/^#approval=[a-f0-9-]{36}$/.test(href??'')?undefined:'_blank'} rel="noopener noreferrer">{children}</a>}}>{text}</ReactMarkdown>;
}
