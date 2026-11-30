import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { z } from '@hono/zod-openapi';

const ProviderFile = z.record(z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/), z.strictObject({
  baseUrl: z.url(), apiKeyFile: z.string().min(1).optional(), allowHttp: z.boolean().default(false),
  tokenParameter: z.enum(['max_tokens', 'max_completion_tokens']).default('max_tokens')
}));
export interface Provider { baseUrl: string; apiKey: string | undefined; tokenParameter: 'max_tokens' | 'max_completion_tokens' }
export type Providers = ReadonlyMap<string, Provider>;
export function loadProviders(file: string | undefined): Providers {
  if (!file) return new Map();
  try {
    const raw = ProviderFile.parse(JSON.parse(readFileSync(file, 'utf8')));
    const entries: [string, Provider][] = Object.entries(raw).map(([ref, config]) => {
      const url = new URL(config.baseUrl);
      if (url.username || url.password || url.search || url.hash || !['https:', 'http:'].includes(url.protocol)) throw new Error('Invalid URL');
      if (url.protocol === 'http:' && !config.allowHttp && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) throw new Error('TLS required');
      const apiKey = config.apiKeyFile ? readFileSync(resolve(dirname(file), config.apiKeyFile), 'utf8').trim() : undefined;
      if (apiKey !== undefined && (!apiKey || /[\r\n]/.test(apiKey) || apiKey.length > 4096)) throw new Error('Invalid key');
      return [ref, {baseUrl: url.href.replace(/\/$/, ''), apiKey, tokenParameter: config.tokenParameter}];
    });
    return new Map(entries);
  } catch { throw new Error('Provider configuration unavailable or invalid'); }
}
