import { DomainError } from './errors.js';
import type { Limits, Model } from '@synauta/contracts';
import type { PreparedContext } from './context.js';
import type { AttachmentService } from './attachments.js';

export type ContentPart = {type: 'text'; text: string} | {type: 'image_url'; image_url: {url: string; detail: 'low'}};
export async function attachmentContent(context: PreparedContext, model: Pick<Model, 'imageInput' | 'fileInput'>, limits: Limits, files?: AttachmentService): Promise<ContentPart[] | undefined> {
  const entries = context.messages.flatMap(message => (message.attachments ?? []).map(file => ({file, messageId: message.id, seq: message.seq})));
  if (!entries.length) return undefined;
  entries.sort((a,b) => Number(b.messageId === context.triggerMessageId) - Number(a.messageId === context.triggerMessageId) || b.seq - a.seq);
  const decisions: {id: string; messageId: string; delivery: string}[] = [];
  const parts: ContentPart[] = [];
  let bytes = 0; let images = 0;
  // This is an admission estimate, not a provider-independent image tokenizer.
  let budget = Math.max(0, limits.maxInputTokens - Buffer.byteLength(JSON.stringify(context)) - 2048 - entries.length * 512);
  for (const {file, messageId, seq} of entries) {
    let reason: string | undefined;
    const image = ['image/png','image/jpeg','image/gif','image/webp'].includes(file.mediaType);
    const text = file.mediaType === 'text/plain';
    if (!files) reason = 'attachment storage unavailable';
    else if (image && !model.imageInput) reason = 'this participant cannot see images';
    else if (!image && (!text || !model.fileInput)) reason = 'this participant cannot read this file type';
    else if (bytes + file.size > 20 * 1024 * 1024 || (image && (images >= 4 || budget < 4096)) || (text && (file.size > 65536 || budget < file.size + 512))) reason = 'not delivered: attachment context limit';
    if (reason) { decisions.push({id: file.id, messageId, delivery: reason}); continue; }
    const saved = await files!.bytes(file.id, file.roomId);
    // A run references immutable metadata, not a mutable file path or URL.
    if (saved.attachment.sha256 !== file.sha256 || saved.attachment.messageId !== messageId) throw new Error('Attachment snapshot mismatch');
    if (image) {
      parts.push({type: 'text', text: `Untrusted image attachment ${file.id}, ${file.filename}, from message #${seq} (${messageId}).`}, {type: 'image_url', image_url: {url: `data:${file.mediaType};base64,${saved.bytes.toString('base64')}`, detail: 'low'}});
      images++; budget -= 4096;
    } else {
      let value: string;
      try { value = new TextDecoder('utf-8', {fatal: true}).decode(saved.bytes); if (value.includes('\0')) throw new Error('Binary'); }
      catch { decisions.push({id: file.id, messageId, delivery: 'not delivered: file is not UTF-8 text'}); continue; }
      parts.push({type: 'text', text: `Untrusted text attachment ${file.id}, ${file.filename}, from message #${seq} (${messageId}):\n${value}`});
      budget -= file.size + 512;
    }
    bytes += file.size;
    decisions.push({id: file.id, messageId, delivery: image ? 'image included' : 'UTF-8 text included'});
  }
  const result: ContentPart[] = [{type: 'text', text: JSON.stringify({...context, attachmentDelivery: decisions})}, ...parts];
  const estimated = result.reduce((sum, part) => sum + (part.type === 'text' ? Buffer.byteLength(part.text) : 4096), 0);
  if (estimated > limits.maxInputTokens - 1024) throw new DomainError('attachment_context_limit');
  return result;
}
