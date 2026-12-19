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
  it('refuses connectors below 0.3.0, warns those below 0.4.0, and does not invent old versions',()=>{
    expect(runnerCompatibility(null).status).toBe('unknown');
    expect(runnerCompatibility(software('0.1.0')).status).toBe('unsupported');
    expect(runnerCompatibility(software('0.1.0')).message).toContain('0.3.0 or later');
    expect(runnerCompatibility(software('0.2.2')).status).toBe('unsupported');
    expect(runnerCompatibility(software('0.3.0')).status).toBe('update_available');
    expect(runnerCompatibility(software('0.3.0')).message).toContain('0.4.2');
    expect(runnerCompatibility(software('0.0.0-stage')).status).toBe('unsupported');
    expect(runnerCompatibility(software('0.0.0-stage')).message).toContain('npm install -g synauta@latest');
    expect(runnerCompatibility(software(RUNNER_POLICY.recommendedVersion)).status).toBe('current');
    expect(runnerCompatibility({...software('0.2.1'),protocol:{min:2,max:2}}).status).toBe('unsupported');
    expect(runnerCompatibility({...software('0.4.0'),latestStable:'9.0.0'}).status).toBe('update_available');
  });
});
