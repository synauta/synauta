// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { AttachmentView, ErrorResponse, IdParam, StorageUsage } from '@synauta/contracts';
import type { AttachmentService } from './attachments.js';
import { DomainError } from './errors.js';

const error = {description: 'Rejected', content: {'application/json': {schema: ErrorResponse}}};
const errors = {400: error, 401: error, 403: error, 404: error, 409: error, 413: error, 429: error, 503: error};
const security = [{ownerBearer: []}, {browserSession: []}];
export function registerAttachments(app: OpenAPIHono, files: AttachmentService) {
  app.openapi(createRoute({method: 'get', path: '/v1/storage', security, responses: {...errors, 200: {description: 'Stored files of this workspace against its limit', content: {'application/json': {schema: StorageUsage}}}}}), async c => c.json(await files.usage(), 200));
  app.openapi(createRoute({method: 'get', path: '/v1/rooms/{id}/attachments', security, request: {params: IdParam}, responses: {...errors, 200: {description: 'Recover ready attachments not yet sent in a message', content: {'application/json': {schema: z.array(AttachmentView)}}}}}), async c => c.json(await files.listPending(c.req.valid('param').id), 200));
  app.openapi(createRoute({method: 'post', path: '/v1/rooms/{id}/attachments', security, request: {params: IdParam, headers: z.object({'x-synauta-filename': z.string().min(1).max(2048), 'x-synauta-file-size': z.string().regex(/^(0|[1-9][0-9]{0,8})$/)})}, responses: {...errors, 200: {description: 'Uploaded attachment; link its id when posting a message', content: {'application/json': {schema: AttachmentView}}}}}), async c => {
    const headers = c.req.valid('header'); let filename: string;
    try { filename = decodeURIComponent(headers['x-synauta-filename']); } catch { throw new DomainError('invalid_filename'); }
    const body = c.req.raw.body ?? new ReadableStream<Uint8Array>({start(controller) { controller.close(); }});
    return c.json(await files.upload(c.req.valid('param').id, filename, Number(headers['x-synauta-file-size']), body), 200);
  });
  app.openapi(createRoute({method: 'get', path: '/v1/attachments/{id}', security, request: {params: IdParam}, responses: {...errors, 200: {description: 'Authenticated attachment bytes', content: {'application/octet-stream': {schema: z.string().openapi({format: 'binary'})}}}}}), async c => {
    const {attachment, body} = await files.download(c.req.valid('param').id);
    const inline = c.req.query('preview') === '1' && ['image/png','image/jpeg','image/webp','image/gif'].includes(attachment.mediaType);
    c.header('Content-Type', inline ? attachment.mediaType : 'application/octet-stream');
    c.header('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="attachment"; filename*=UTF-8''${encodeURIComponent(attachment.filename).replace(/['()*]/g, ch => '%' + ch.charCodeAt(0).toString(16).toUpperCase())}`);
    c.header('Content-Length', String(attachment.size)); c.header('Content-Security-Policy', "default-src 'none'; sandbox");
    return c.body(body, 200);
  });
  app.openapi(createRoute({method: 'delete', path: '/v1/attachments/{id}', security, request: {params: IdParam}, responses: {...errors, 200: {description: 'Unsent attachment removed', content: {'application/json': {schema: z.object({ok: z.literal(true)})}}}}}), async c => { await files.removePending(c.req.valid('param').id); return c.json({ok: true as const}, 200); });
}
