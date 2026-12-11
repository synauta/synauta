// SPDX-License-Identifier: AGPL-3.0-only
import {homedir} from 'node:os';
import {join} from 'node:path';
import {describe, expect, it} from 'vitest';
import {userPaths} from '../src/home.js';

describe('userPaths', () => {
  it('keeps the historical locations without SYNAUTA_HOME', () => {
    expect(userPaths({})).toEqual({
      data: join(homedir(), '.local', 'share', 'synauta'),
      state: join(homedir(), '.local', 'state', 'synauta'),
      cache: join(homedir(), '.cache', 'synauta'),
      servicePrefix: 'ai.synauta.connector.',
      home: null,
    });
  });

  it('moves every per-user location under SYNAUTA_HOME', () => {
    const paths = userPaths({SYNAUTA_HOME: '/tmp/x/.synauta-next'});
    expect(paths.data).toBe('/tmp/x/.synauta-next/share');
    expect(paths.state).toBe('/tmp/x/.synauta-next/state');
    expect(paths.cache).toBe('/tmp/x/.synauta-next/cache');
    expect(paths.servicePrefix).toMatch(/^ai\.synauta\.connector\.synautanext[0-9a-f]{6}\.$/);
    expect(userPaths({SYNAUTA_HOME: '/tmp/y/.synauta-next'}).servicePrefix).not.toBe(paths.servicePrefix);
  });

  it('keeps an explicit update cache directory', () => {
    expect(userPaths({SYNAUTA_HOME: '/tmp/h', SYNAUTA_UPDATE_CACHE_DIR: '/tmp/c'}).cache).toBe('/tmp/c');
  });

  it('rejects a relative or unsafe SYNAUTA_HOME', () => {
    expect(() => userPaths({SYNAUTA_HOME: 'relative'})).toThrow(/absolute path/);
    expect(() => userPaths({SYNAUTA_HOME: '/tmp/a\nb'})).toThrow(/absolute path/);
  });
});
