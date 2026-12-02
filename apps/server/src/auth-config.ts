// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { z } from '@hono/zod-openapi';

export interface GitHubConfig { clientId: string; clientSecret: string; ownerId: string }
export interface LoginConfig { ownerKeyLogin: boolean; github?: GitHubConfig }
const FileConfig = z.strictObject({ownerKeyLogin: z.boolean().optional(), github: z.strictObject({
  clientId: z.string().regex(/^[A-Za-z0-9_.-]{1,100}$/), clientSecretFile: z.string().min(1), ownerId: z.string().regex(/^[1-9][0-9]{0,19}$/)
}).optional()});
export function loadLoginConfig(file: string | undefined, origin: string): LoginConfig {
  const ownerKeyLogin = new URL(origin).protocol === 'http:';
  if (!file) {
    if (!ownerKeyLogin) throw new Error('Configure GitHub login or explicitly enable owner-key login before serving a remote browser');
    return {ownerKeyLogin};
  }
  try {
    const parsed = FileConfig.parse(JSON.parse(readFileSync(file, 'utf8')));
    if (!parsed.github) {
      if (!(parsed.ownerKeyLogin ?? ownerKeyLogin)) throw new Error('No browser login method');
      return {ownerKeyLogin: true};
    }
    const clientSecret = readFileSync(resolve(dirname(file), parsed.github.clientSecretFile), 'utf8').trim();
    if (!/^[\x21-\x7e]{20,256}$/.test(clientSecret)) throw new Error('Invalid');
    return {ownerKeyLogin: parsed.ownerKeyLogin ?? ownerKeyLogin, github: {clientId: parsed.github.clientId, ownerId: parsed.github.ownerId, clientSecret}};
  } catch { throw new Error('Login configuration unavailable or invalid'); }
}
