// SPDX-License-Identifier: AGPL-3.0-only
import {useEffect,useState} from 'react';
import {BUILD_INFO, VersionInfo, UPGRADE_GUIDE, releaseNotes, type VersionDetails} from '@synauta/contracts';
import {api} from './api.js';

type Update = {status:'disabled'|'available'|'current'|'unavailable';checkedAt:string|null;latestVersion:string|null;releaseUrl:string|null};
export function differentBuild(expected:VersionDetails['web']) {
  return expected.version!==BUILD_INFO.version || expected.commit!==BUILD_INFO.commit || expected.buildTime!==BUILD_INFO.buildTime;
}
/** Never auto-reload: drafts, uploads and confirmations belong to the user. */
export async function reloadBuild() {
  if('serviceWorker' in navigator) {
    try {
      const registrations=await navigator.serviceWorker.getRegistrations();
      const own=registrations.find(r=>(r.waiting?.scriptURL ?? r.active?.scriptURL)===new URL('/sw.js',location.origin).href);
      if(own?.waiting) {
        await new Promise<void>(resolve=>{
          const done=()=>{navigator.serviceWorker.removeEventListener('controllerchange',done);clearTimeout(timer);resolve();};
          const timer=setTimeout(done,3000);navigator.serviceWorker.addEventListener('controllerchange',done);
          own.waiting!.postMessage({type:'SKIP_WAITING'});
        });
      }
    }catch{/* A regular reload remains available when worker access fails. */}
  }
  location.reload();
}
export function useVersions(enabled:boolean) {
  const [version,setVersion]=useState<VersionDetails|null>(null);
  const [updates,setUpdates]=useState<Update|null>(null);
  const [error,setError]=useState('');
  useEffect(()=>{
    if(!enabled){setVersion(null);setUpdates(null);return;}
    let cancelled=false,busy=false;
    const refresh=async()=>{
      if(busy)return;busy=true;
      try {
        const response=await fetch('/version',{cache:'no-store',signal:AbortSignal.timeout(5000)});
        if(!response.ok)throw new Error('unavailable');
        const value=VersionInfo.parse(await response.json());
        if(!cancelled){setVersion(value);setError('');}
        const result=await api<Update>('/v1/updates');if(!cancelled)setUpdates(result);
      }catch{if(!cancelled)setError('Version or update information is unavailable. Try again when connected.');}
      finally{busy=false;}
    };
    const focus=()=>{if(document.visibilityState==='visible')void refresh();};
    void refresh();const timer=setInterval(focus,60000);window.addEventListener('focus',focus);
    return()=>{cancelled=true;clearInterval(timer);window.removeEventListener('focus',focus);};
  },[enabled]);
  return {version,updates,error};
}
export function VersionNotices({info,hasDraft}:{info:ReturnType<typeof useVersions>;hasDraft:boolean}) {
  const [dismissed,setDismissed]=useState(()=>{try{return Number(localStorage.getItem('synauta-update-dismissed') ?? 0);}catch{return 0;}});
  return <div className="version-notices" aria-live="polite">
    {info.version && differentBuild(info.version.web) && <div className="notice"><span>A new version is available. Reload.</span> <button disabled={hasDraft} onClick={()=>void reloadBuild()}>Reload</button>{hasDraft && <p className="small-note">Send or copy your draft and finish any open form before reloading.</p>}</div>}
    {info.updates?.status==='available' && Date.now()-dismissed>=86400000 && <div className="notice"><span>Synauta {info.updates.latestVersion} is available.</span> <a href={info.updates.releaseUrl!} target="_blank" rel="noreferrer">Release notes</a> <a href={UPGRADE_GUIDE} target="_blank" rel="noreferrer">Upgrade guide</a> <button onClick={()=>{const now=Date.now();setDismissed(now);try{localStorage.setItem('synauta-update-dismissed',String(now));}catch{/* Session-only dismissal. */}}}>Dismiss for today</button></div>}
  </div>;
}
export function About({info}:{info:ReturnType<typeof useVersions>}) {
  return <section className="settings-form"><h3>About Synauta</h3><p>The web app and server can update independently of the connectors on your agent computers.</p>
    <dl className="version-details"><div><dt>Web app</dt><dd>{BUILD_INFO.version}{BUILD_INFO.dirty?' · development build':''}<small>Commit {BUILD_INFO.commit}<br/>Built {BUILD_INFO.buildTime}</small></dd></div>
    <div><dt>Server</dt><dd>{info.version?.server.version ?? 'Unavailable'}{info.version && <small>Commit {info.version.server.commit}<br/>Built {info.version.server.buildTime}</small>}</dd></div>
    <div><dt>Runner protocol</dt><dd>{info.version?`v${info.version.runnerProtocol.min}–v${info.version.runnerProtocol.max}`:'Unknown'}</dd></div>
    <div><dt>Minimum / recommended connector</dt><dd>{info.version?`${info.version.minimumRunnerVersion} / ${info.version.recommendedRunnerVersion}`:'Unknown'}</dd></div></dl>
    <p>{info.updates?.status==='disabled'?'Release checks are disabled on this server. Hosted updates are managed by the operator.':info.updates?.status==='current'?'Current with the latest stable release at the last check.':info.updates?.status==='available'?`Stable release ${info.updates.latestVersion} is available.`:'Latest release could not be checked.'}</p>
    {info.updates?.checkedAt && <p className="small-note">Last checked: {new Date(info.updates.checkedAt).toLocaleString()}. Public release checks are cached for 24 hours, including failed attempts.</p>}
    {info.error && <p role="status">{info.error}</p>}
    <a href={info.version?.releaseUrl ?? releaseNotes(BUILD_INFO.version)} target="_blank" rel="noreferrer">What’s new in this version</a>
    <a href={UPGRADE_GUIDE} target="_blank" rel="noreferrer">Upgrade instructions</a>
    <p>For a connection’s running version and upgrade status, open <strong>Agents &amp; connections</strong> and the computer's <strong>Manage</strong> section. Installing a package does not update a running connector; restart it when its current work has finished.</p>
  </section>;
}
