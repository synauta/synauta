// SPDX-License-Identifier: Apache-2.0
import {describe,it,expect} from 'vitest';
import {compareVersions,runnerCompatibility,RUNNER_POLICY,RunnerSoftware} from '../src/version.js';
const software=(version:string)=>RunnerSoftware.parse({version,commit:'unknown',buildTime:'2026-12-04T00:00:00.000Z',host:'fixture',protocol:{min:1,max:1},installMethod:'npm'});
describe('version and protocol compatibility',()=>{
  it('orders stable and prerelease versions independently of build metadata',()=>{
    expect(compareVersions('0.2.1','0.2.1-rc.12')).toBe(1);
    expect(compareVersions('0.2.1-rc.10','0.2.1-rc.2')).toBe(1);
    expect(compareVersions('0.2.1+build.1','0.2.1+build.2')).toBe(0);
    expect(compareVersions('0.10.0','0.9.9')).toBe(1);
  });
  it('requires a valid 0.4 runtime and a compatible protocol',()=>{
    for(const value of [null,undefined,...['0.2.9','0.3.9','0.4.0-rc.1','0.5.0-rc.1','0.5.0','1.0.0'].map(software),
      {...software('0.4.1'),protocol:{min:2,max:2}}]) {
      expect(runnerCompatibility(value)).toMatchObject({status:'unsupported',message:expect.stringContaining('synauta@0.4')});
    }
    for(const version of ['0.4.0','0.4.1','0.4.2','0.4.99+build.1'])
      expect(runnerCompatibility(software(version)).status).not.toBe('unsupported');
    expect(runnerCompatibility({...software(RUNNER_POLICY.recommendedVersion),latestStable:'0.5.0'}).status).toBe('current');
  });
});
