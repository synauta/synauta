// SPDX-License-Identifier: Apache-2.0
import {z} from '@hono/zod-openapi';
import {ROOMS_VERSION} from './adapter.js';
export {BUILD_INFO} from './build-info.js';

export const SoftwareVersion = z.string().max(80).regex(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:[a-zA-Z][a-zA-Z0-9-]*|0|[1-9]\d*)(?:\.(?:[a-zA-Z][a-zA-Z0-9-]*|0|[1-9]\d*))*)?(?:\+[a-zA-Z0-9.-]+)?$/);
export const ProtocolRange = z.strictObject({min:z.number().int().min(1).max(100),max:z.number().int().min(1).max(100)}).refine(v=>v.min<=v.max);
export const InstallMethod = z.enum(['npm','homebrew','source','unknown']);
export type InstallKind = z.infer<typeof InstallMethod>;
export const RunnerSoftware = z.strictObject({
  version:SoftwareVersion, commit:z.string().regex(/^(?:[a-f0-9]{40}|unknown)$/),
  buildTime:z.iso.datetime(), host:z.string().min(1).max(253),
  protocol:ProtocolRange, installMethod:InstallMethod,
  latestStable:SoftwareVersion.nullable().optional(),
});
export const RUNNER_POLICY = {
  protocol:{min:1,max:1}, minimumVersion:'0.3.0', recommendedVersion:ROOMS_VERSION,
  // 0.2 connectors cannot read this server's registration reply; 0.3 is warned; 0.4.2 accepts only 0.4 connectors.
  deprecatedBelow:'0.4.0', supportEnds:'0.4.2',
} as const;
export const UPGRADE_GUIDE = 'https://github.com/synauta/synauta/blob/main/docs/upgrading.md';
export const BuildInfo = z.strictObject({version:SoftwareVersion,commit:z.string(),buildTime:z.iso.datetime(),dirty:z.boolean()});
export const VersionInfo = z.strictObject({
  server:BuildInfo, web:BuildInfo,
  runnerProtocol:ProtocolRange, minimumRunnerVersion:SoftwareVersion, recommendedRunnerVersion:SoftwareVersion,
  releaseUrl:z.string().url(), upgradeUrl:z.string().url(), updatesEnabled:z.boolean(),
});
export type VersionDetails = z.infer<typeof VersionInfo>;
/** Releases before 0.3.0 were tagged server-vX.Y.Z; later ones vX.Y.Z. */
export const releaseNotes = (version:string) => {
  const value=SoftwareVersion.parse(version),[major=0,minor=0]=value.split('.').map(Number);
  return `https://github.com/synauta/synauta/releases/tag/${major===0&&minor<3?'server-v':'v'}${value}`;
};
export function upgradeCommand(method:InstallKind) {
  return method === 'npm' ? 'npm install -g synauta@latest' : method === 'homebrew' ? 'brew update && brew upgrade synauta/tap/synauta' : 'synauta runner upgrade';
}
/** SemVer ordering, including numeric prereleases; build metadata is ignored. */
export function compareVersions(a:string,b:string):number {
  const parts=(v:string)=>{SoftwareVersion.parse(v);const [core,pre]=v.split('+')[0]!.split(/-(.*)/s);return {core:core!.split('.'),pre:pre?.split('.')};};
  const x=parts(a),y=parts(b);
  for(let n=0;n<3;n++){const delta=BigInt(x.core[n]!)-BigInt(y.core[n]!);if(delta)return delta>0?1:-1;}
  if(!x.pre || !y.pre)return x.pre?-1:y.pre?1:0;
  for(let n=0;n<Math.max(x.pre.length,y.pre.length);n++) {
    const u=x.pre[n],v=y.pre[n];if(u===v)continue;if(u===undefined)return -1;if(v===undefined)return 1;
    const un=/^\d+$/.test(u),vn=/^\d+$/.test(v);
    if(un&&vn)return BigInt(u)>BigInt(v)?1:-1;
    if(un!==vn)return un?-1:1;return u>v?1:-1;
  }
  return 0;
}
export function runnerCompatibility(software:z.infer<typeof RunnerSoftware>|null|undefined, policy:typeof RUNNER_POLICY|{protocol:{min:number;max:number};minimumVersion:string;recommendedVersion:string;deprecatedBelow:string;supportEnds:string}=RUNNER_POLICY) {
  if(!software)return {status:'unknown' as const,message:'Version unknown. Update and restart this connector to report its running version.'};
  const command=upgradeCommand(software.installMethod);
  if(software.protocol.max<policy.protocol.min || software.protocol.min>policy.protocol.max || compareVersions(software.version,policy.minimumVersion)<0)
    return {status:'unsupported' as const,message:`This server requires Synauta ${policy.minimumVersion} or later and runner protocol v${policy.protocol.min}–v${policy.protocol.max}. Upgrade: ${command}. Restart the connector afterward.`};
  if(compareVersions(software.version,policy.deprecatedBelow)<0)
    return {status:'update_available' as const,message:`This connector is supported with a warning. Support is planned to end in server ${policy.supportEnds}; upgrade before then: ${command}.`};
  const recommended=software.latestStable && compareVersions(software.latestStable,policy.recommendedVersion)>0?software.latestStable:policy.recommendedVersion;
  return compareVersions(software.version,recommended)<0 ? {status:'update_available' as const,message:`Synauta ${recommended} is available. Upgrade: ${command}. Restart the connector afterward.`} : {status:'current' as const,message:'Current for this server.'};
}
