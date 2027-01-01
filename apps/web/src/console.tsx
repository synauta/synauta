// SPDX-License-Identifier: AGPL-3.0-only
import {StrictMode,useEffect,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Login,type Session} from './auth.js';
import {api,ApiError,errorText,setCsrf} from './api.js';
import {TrialAccessPanel} from './trial-access.js';
import {BUILD_INFO} from '@synauta/contracts';
import './style.css';

function Console(){
  const [session,setSession]=useState<Session|null>(null),[loading,setLoading]=useState(true),[error,setError]=useState('');
  useEffect(()=>{
    void api<Session>('/auth/session').then(async value=>{setCsrf(value.csrf);setSession(await api<Session>('/auth/refresh','POST'));}).catch(()=>{}).finally(()=>setLoading(false));
    const expired=()=>{setSession(null);setCsrf('');};
    window.addEventListener('synauta:unauthorized',expired);return()=>window.removeEventListener('synauta:unauthorized',expired);
  },[]);
  useEffect(()=>{
    if(!session)return;
    const renew=()=>{if(document.visibilityState==='visible')void api('/auth/refresh','POST').catch(e=>{if(e instanceof ApiError&&e.status===401){setSession(null);setCsrf('');}});};
    const timer=setInterval(renew,240000);document.addEventListener('visibilitychange',renew);
    return()=>{clearInterval(timer);document.removeEventListener('visibilitychange',renew);};
  },[session]);
  return <div className="platform-console">
    <header className="console-header"><a href="/" className="console-brand"><img src="/favicon.svg" alt=""/>Synauta <span>Platform console</span></a>
      {session&&<button onClick={()=>void api('/auth/logout','POST').then(()=>{setSession(null);setCsrf('');}).catch(e=>setError(errorText(e)))}>Sign out</button>}</header>
    <main className="console-content">
      {error&&<p role="alert" className="error">{error}</p>}
      {loading?<p>Opening the console…</p>:session?<><div className="console-title"><div className="eyebrow">PLATFORM ACCESS</div><h1>Trial access</h1><p>Review who can use this Synauta service.</p></div><TrialAccessPanel/></>:<section className="console-login"><h1>Sign in to the platform console</h1><p>Use the configured operator account. Login and account verification are handled by your identity service.</p><Login accessRequiredMessage="Platform console access is restricted to the configured operator. Sign in with that account." onLogin={()=>window.location.replace('/')}/></section>}
    </main><footer className="console-footer">Synauta {BUILD_INFO.version} · Platform administration</footer>
  </div>;
}
createRoot(document.getElementById('root')!).render(<StrictMode><Console/></StrictMode>);
