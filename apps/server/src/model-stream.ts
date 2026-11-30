import { z } from '@hono/zod-openapi';

export const ModelUsage = z.object({prompt_tokens: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(), completion_tokens: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(), cost: z.number().finite().nonnegative().optional()});
export class SecretRedactor {
  private pending = '';
  constructor(private readonly secret: string | undefined) {}
  push(text: string, final = false): string {
    this.pending += text;
    if (this.secret) this.pending = this.pending.split(this.secret).join('[redacted]');
    const keep = final ? 0 : Math.max(0, (this.secret?.length ?? 1) - 1);
    const take = Math.max(0, this.pending.length - keep);
    const safe = this.pending.slice(0, take); this.pending = this.pending.slice(take); return safe;
  }
}

export async function* sseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0; let pending = '';
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      bytes += next.value.byteLength;
      if (bytes > 2 * 1024 * 1024) { await reader.cancel(); throw new Error('Stream exceeds limit'); }
      pending += decoder.decode(next.value, {stream: true});
      for (;;) {
        const boundary = /\r\n\r\n|\n\n|\r\r/.exec(pending);
        if (!boundary) break;
        const frame = pending.slice(0, boundary.index); pending = pending.slice(boundary.index + boundary[0].length);
        const data = frame.split(/\r\n|\n|\r/).filter(line => line.startsWith('data:')).map(line => line.slice(5).replace(/^ /, '')).join('\n');
        if (data) yield data;
      }
    }
  } finally { reader.releaseLock(); }
}
