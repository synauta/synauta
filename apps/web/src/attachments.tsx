// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { fileSize } from './format.js';
import { createContext, useEffect, useRef, useState } from 'react';
import type { Attachment } from '@synauta/contracts';
import { errorText } from './api.js';
import { attachmentBlob } from './attachment-download.js';

/** Files of the room's messages that the page has read, by id: a card can then name a file and show a picture. */
export const KnownFiles = createContext<ReadonlyMap<string, Attachment>>(new Map());

export function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob); const link = document.createElement('a');
  link.href = url; link.download = filename; document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
function ImagePreview({file}: {file: Attachment}) {
  const container = useRef<HTMLDivElement>(null); const [visible, setVisible] = useState(false);
  const [url, setUrl] = useState(''); const [failed, setFailed] = useState(false); const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) { setVisible(true); observer.disconnect(); } }, {rootMargin:'200px'});
    if (container.current) observer.observe(container.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!visible) return;
    let cancelled = false; let objectUrl = ''; setFailed(false);
    void attachmentBlob(file.id, true, () => cancelled).then(blob => {
      if (!blob || cancelled) return;
      objectUrl = URL.createObjectURL(blob); setUrl(objectUrl);
    }).catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [file.id, visible, attempt]);
  return <div ref={container} className="attachment-preview">{url ? <a href={url} target="_blank" rel="noopener noreferrer" aria-label={`View ${file.filename}`}><img src={url} alt={file.filename}/></a> : failed ? <button type="button" onClick={() => setAttempt(value => value + 1)}>Retry preview</button> : <small>Loading preview…</small>}</div>;
}
export function AttachmentList({files}: {files: Attachment[]}) {
  const [error, setError] = useState('');
  return <div className="attachment-list">{files.map(file => <div className="attachment-card" key={file.id}>
    {file.mediaType.startsWith('image/') && <ImagePreview file={file}/>}
    <button className="text-button" onClick={() => { setError(''); void attachmentBlob(file.id).then(blob => { if (blob) saveBlob(blob, file.filename); }).catch(e => setError(errorText(e))); }}>{file.filename}</button><small>{fileSize(file.size)} · {file.mediaType}</small>
  </div>)}{error && <p className="error" role="alert">{error}</p>}</div>;
}
