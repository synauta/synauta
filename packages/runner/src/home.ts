// SPDX-License-Identifier: AGPL-3.0-only
import {createHash} from 'node:crypto';
import {homedir} from 'node:os';
import {basename,isAbsolute,join} from 'node:path';

export type UserPaths = {
  /** Connections and ACP adapters. */
  data: string;
  /** Managed service records. */
  state: string;
  /** Update-check cache. */
  cache: string;
  /** Prefix for launchd labels and systemd unit names. */
  servicePrefix: string;
  /** SYNAUTA_HOME, when this installation is isolated from the default one. */
  home: string | null;
};

/**
 * Per-user locations. Without SYNAUTA_HOME they are the historical defaults.
 * With it, every per-user file lives below that directory and managed services
 * get their own label prefix, so a candidate build can run beside the normal one.
 */
export function userPaths(env: NodeJS.ProcessEnv = process.env): UserPaths {
  const home = env.SYNAUTA_HOME?.trim() || null;
  if (home !== null && (!isAbsolute(home) || /[\r\n\0]/.test(home))) throw new Error('SYNAUTA_HOME must be an absolute path.');
  const user = homedir();
  const tag = home === null ? '' : (basename(home).toLowerCase().replace(/[^a-z0-9]/g, '') || 'home') + createHash('sha256').update(home).digest('hex').slice(0, 6) + '.';
  return {
    data: home === null ? join(user, '.local', 'share', 'synauta') : join(home, 'share'),
    state: home === null ? join(user, '.local', 'state', 'synauta') : join(home, 'state'),
    cache: env.SYNAUTA_UPDATE_CACHE_DIR || (home === null ? join(user, '.cache', 'synauta') : join(home, 'cache')),
    servicePrefix: 'ai.synauta.connector.' + tag,
    home,
  };
}
/** The command this connector was started as, for instructions it prints. A candidate build sets SYNAUTA_COMMAND. */
export function commandName(env: NodeJS.ProcessEnv = process.env) {
  return /^synauta(-[a-z0-9-]+)?$/.test(env.SYNAUTA_COMMAND ?? '') ? env.SYNAUTA_COMMAND! : 'synauta';
}
