// SPDX-License-Identifier: AGPL-3.0-only
import {it,expect} from 'vitest';
import {BUILD_INFO} from '@synauta/contracts';
import {differentBuild} from '../src/version.js';
it('detects a stale tab by immutable build metadata, including rebuilds of the same version',()=>{
  expect(differentBuild(BUILD_INFO)).toBe(false);
  expect(differentBuild({...BUILD_INFO,version:'0.1.0'})).toBe(true);
  expect(differentBuild({...BUILD_INFO,commit:'f'.repeat(40)})).toBe(true);
  expect(differentBuild({...BUILD_INFO,buildTime:'2020-01-01T00:00:00.000Z'})).toBe(true);
});
