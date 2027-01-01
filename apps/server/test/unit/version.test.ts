// SPDX-License-Identifier: AGPL-3.0-only
import {it,expect} from 'vitest';
import {BUILD_INFO,VersionInfo,RUNNER_POLICY} from '@synauta/contracts';
import {createApp} from '../../src/app.js';
import {versionServices} from '../../src/version.js';
it('exposes only embedded public build information and keeps update checks authenticated',async()=>{
  const app=createApp({ownerToken:'a'.repeat(64),ready:async()=>{}});
  const response=await app.request('/version');expect(response.status).toBe(200);expect(response.headers.get('cache-control')).toBe('no-store');
  const info=VersionInfo.parse(await response.json());expect(info.server).toEqual(BUILD_INFO);expect(info.web).toEqual(BUILD_INFO);expect(info.minimumRunnerVersion).toBe(RUNNER_POLICY.minimumVersion);
  expect(JSON.stringify(info)).not.toContain('a'.repeat(64));
  expect((await app.request('/v1/updates')).status).toBe(401);
  expect(versionServices('https://app.synauta.ai',{}).info.updatesEnabled).toBe(false);
  expect(versionServices('https://example.test',{SYNAUTA_UPDATE_CHECK:'0'}).info.updatesEnabled).toBe(false);
});
