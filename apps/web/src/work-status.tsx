// SPDX-License-Identifier: AGPL-3.0-only
import type { WorkStatus } from '@synauta/contracts';
export function WorkProgress({status}:{status:WorkStatus|undefined}) {
  if(!status)return <small className="work-progress muted">No work reported yet</small>;
  if(!status.supported)return <small className="work-progress muted">Detailed progress unavailable; update the connector</small>;
  const report=status.report;
  if(!report)return <small className="work-progress muted">{status.active?'Working; no progress report yet':'No progress reported for the last turn'}</small>;
  return <div className={`work-progress ${status.active&&!report.stale?report.state:'muted'}`}><strong>{!status.active?'Last report':report.stale?'Stale report':report.state.replaceAll('_',' ')}</strong><p>{report.summary}</p><small>Reported <time dateTime={report.receivedAt}>{new Date(report.receivedAt).toLocaleTimeString()}</time>{report.stale?' · No update in over a minute':''}</small></div>;
}
