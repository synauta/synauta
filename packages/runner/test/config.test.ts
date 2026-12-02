// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.js';
it('loads only Synauta connection configuration and never imports agent credentials or repository paths', async () => {
  const root = await mkdtemp(join(tmpdir(), 'synauta-connector-'));
  const p = join(root,'connection.json');
  const config = {server:'https://example.invalid',credentialFile:'token',stateDirectory:'state',instances:[{id:randomUUID()}]};
  const fetcher = vi.spyOn(globalThis,'fetch').mockRejectedValue(new Error('No network'));
  try {
    await writeFile(p,JSON.stringify(config),{mode:0o600});
    const value=loadConfig(p);expect(value.credentialFile).toBe(join(root,'token'));expect(value.instances).toEqual(config.instances);
    for(const invalid of [{...config,instances:[{...config.instances[0],authFile:'/unread/agent/auth.json'}]},{...config,instances:[{...config.instances[0],apiKeyFile:'/unread/key'}]},{...config,repositories:{x:'/unread/repository'}},{...config,server:'http://remote.invalid'},{...config,instances:[config.instances[0],config.instances[0]]}]) {
      await writeFile(p,JSON.stringify(invalid));expect(()=>loadConfig(p)).toThrow('Invalid Synauta connection configuration');
    }
    expect(fetcher).not.toHaveBeenCalled();
  } finally {fetcher.mockRestore();await rm(root,{recursive:true,force:true});}
});
