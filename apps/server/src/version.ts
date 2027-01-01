// SPDX-License-Identifier: AGPL-3.0-only
import {join} from 'node:path';
import {BUILD_INFO, RUNNER_POLICY, UPGRADE_GUIDE, releaseNotes} from '@synauta/contracts';
import {UpdateChecker} from '@synauta/contracts/updates';

export function versionServices(origin:string, env:NodeJS.ProcessEnv=process.env) {
  const enabled=env.SYNAUTA_UPDATE_CHECK!=='0' && !env.CI && !env.VITEST && origin!=='https://app.synauta.ai';
  const checker=new UpdateChecker(join(env.SYNAUTA_UPDATE_CACHE_DIR ?? '.local/updates','github.json'),'github',{env,disabled:!enabled});
  return {
    info:{server:BUILD_INFO,web:BUILD_INFO,runnerProtocol:RUNNER_POLICY.protocol,minimumRunnerVersion:RUNNER_POLICY.minimumVersion,recommendedRunnerVersion:RUNNER_POLICY.recommendedVersion,
      releaseUrl:releaseNotes(BUILD_INFO.version),upgradeUrl:UPGRADE_GUIDE,updatesEnabled:Boolean(enabled)},
    updates:()=>checker.check(),
  };
}
