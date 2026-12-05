// SPDX-License-Identifier: AGPL-3.0-only
import {useEffect,useRef,useState} from 'react';
import {TrialUsers,TrialUser,type TrialUserView} from '@synauta/contracts';
import {api,ApiError,errorText} from './api.js';

const explain=(error:unknown)=>error instanceof ApiError?({
  trial_account_changed:'This account changed. Refresh the list and review it again.',
  trial_change_unconfirmed:'The change could not be confirmed. Refresh to check its status before trying again.',
  trial_access_unavailable:'Trial access is unavailable. Ask your identity service operator to check the connection.',
  trial_access_busy:'Another access change is in progress. Refresh and try again.',
  trial_access_inherited:'This access comes from an identity-service group or composite role. Manage it in the identity service.',
  trial_account_not_eligible:'This account is disabled or has not signed in with a supported provider.',
}[error.code]??errorText(error)):errorText(error);

export function TrialAccessPanel(){
  const [users,setUsers]=useState<TrialUserView[]>([]),[search,setSearch]=useState(''),[query,setQuery]=useState('');
  const [offset,setOffset]=useState(0),[next,setNext]=useState<number|null>(null),[refresh,setRefresh]=useState(0);
  const [loading,setLoading]=useState(true),[saving,setSaving]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const [selected,setSelected]=useState<{user:TrialUserView;action:'approve'|'revoke'}|null>(null);
  const confirmation=useRef<HTMLDivElement>(null);
  useEffect(()=>{if(selected)confirmation.current?.focus();},[selected]);
  useEffect(()=>{
    let current=true;setLoading(true);setError('');setSelected(null);setUsers([]);
    void api<unknown>(`/v1/operator/trial-users?${new URLSearchParams({offset:String(offset),search:query})}`).then(value=>{
      const result=TrialUsers.parse(value);if(current){setUsers(result.users);setNext(result.nextOffset);}
    }).catch(e=>{if(current)setError(explain(e));}).finally(()=>{if(current)setLoading(false);});
    return()=>{current=false;};
  },[offset,query,refresh]);
  async function change(){
    if(!selected||saving)return;setSaving(true);setError('');setNotice('');
    try{
      const user=TrialUser.parse(await api(`/v1/operator/trial-users/${selected.user.id}`,'POST',{action:selected.action,revision:selected.user.revision}));
      setUsers(list=>list.map(u=>u.id===user.id?user:u));
      setNotice(selected.action==='approve'?'Access approved. Ask this person to sign in again.':'New sign-ins are blocked. Existing browser sessions may remain active for up to eight hours.');setSelected(null);
    }catch(e){setError(explain(e));setSelected(null);}
    finally{setSaving(false);}
  }
  return <section className="trial-access">
    <p>Approve people who have signed in with GitHub or Google. Each approved person gets their own private workspace.</p>
    <form className="trial-search" onSubmit={e=>{e.preventDefault();setOffset(0);setQuery(search.trim());setRefresh(n=>n+1);setNotice('');}}>
      <label>Find an account<input value={search} maxLength={200} onChange={e=>setSearch(e.target.value)} placeholder="Name, email or username" disabled={saving}/></label>
      <button disabled={loading||saving}>Search</button><button type="button" disabled={loading||saving} onClick={()=>setRefresh(n=>n+1)}>Refresh</button>
    </form>
    {error&&<p className="error" role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
    {loading?<p role="status">Loading accounts…</p>:<>
      {!users.length&&<p>No matching accounts. Ask the person to sign in once, then refresh.</p>}
      <ul className="trial-users">{users.map(user=><li key={user.id}>
        <div><strong>{user.name||user.username}</strong><div>{user.email??user.username}</div>
          <small>{user.providers.join(', ')||'No linked sign-in provider'}{user.email&&!user.emailVerified?' · Email not verified':''}</small>
          <details><summary>Account identity</summary><code>{user.id}</code><p>Username: {user.username}</p></details>
        </div><div className="trial-actions"><span>{!user.enabled?'Disabled':user.access==='protected'?'Operator':user.access==='inherited'?'Approved externally':user.access==='approved'?'Approved':'Awaiting approval'}</span>
          {(user.access==='approved'||user.enabled&&user.providers.length>0&&user.access==='pending')&&<button disabled={saving||selected!==null} onClick={()=>{setError('');setNotice('');setSelected({user,action:user.access==='pending'?'approve':'revoke'});}}>{user.access==='pending'?'Approve access':'Revoke access'}</button>}
        </div>
    {selected?.user.id===user.id&&<div className="trial-confirm" ref={confirmation} tabIndex={-1} role="group" aria-label="Confirm access change">
      <h3>{selected.action==='approve'?'Approve access':'Revoke access'} for {selected.user.email??selected.user.username}?</h3>
      <p>{selected.action==='approve'?'This person will be able to create private rooms and connect their own agents. This does not share your workspace.':'This blocks new sign-ins. Existing browser sessions may remain active for up to eight hours. Running agents, schedules and stored data are not removed.'}</p>
      <button disabled={saving} onClick={()=>void change()}>{saving?'Saving…':selected.action==='approve'?'Confirm approval':'Confirm revocation'}</button> <button disabled={saving} onClick={()=>setSelected(null)}>Cancel</button>
    </div>}
      </li>)}</ul>
      <div className="trial-pagination"><button disabled={saving||offset===0} onClick={()=>setOffset(Math.max(0,offset-25))}>Previous</button><span>Page {offset/25+1}</span><button disabled={saving||next===null} onClick={()=>setOffset(next!)}>Next</button></div>
    </>}
    <p className="small-note">Only the service operator can manage trial access. Account linking and provider settings remain in the identity service.</p>
  </section>;
}
