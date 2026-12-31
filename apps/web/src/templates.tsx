// SPDX-License-Identifier: AGPL-3.0-only
import {useEffect, useState} from 'react';
import {ROOM_RULES_MAX_LENGTH, TemplateFile, type TemplateView} from '@synauta/contracts';
import {api, ApiError, errorText} from './api.js';
import {AuthorizationField} from './authorization.js';
import './templates.css';

export type Template = typeof TemplateView._output;
export type Catalog = {canManageSite: boolean; templates: Template[]};
type Scope = Template['scope'];
const path = '/v1/templates';
const labels = {site:'Site', mine:'Mine'};

export function templateError(error: unknown) {
  return error instanceof ApiError && error.status === 409
    ? 'The template or room has changed. Reopen to review the latest version.'
    : errorText(error);
}

export async function readTemplate(file: File) {
  if (file.size > 65536) return null;
  const parsed = TemplateFile.safeParse(await file.text().then(text => JSON.parse(text)).catch(() => null));
  return parsed.success ? parsed.data : null;
}

function Suggestion({item}: {item: Template}) {
  return item.suggestedAuthorization && <details><summary>Suggested authorization</summary>
    <AuthorizationField value={item.suggestedAuthorization}/>
  </details>;
}

function History({item}: {item: Template}) {
  const [versions,setVersions] = useState<Template[]>();
  const [error,setError] = useState('');
  return <details onToggle={event => {
    if (event.currentTarget.open && !versions) {
      setError('');
      void api<Template[]>(path+'/'+item.id+'/versions').then(setVersions, e => setError(errorText(e)));
    }
  }}>
    <summary>Earlier versions</summary>
    {error && <p className="error" role="alert">{error}</p>}
    {versions?.filter(v => v.version < item.version).map(v => <details key={v.version}>
      <summary>v{v.version} · {v.name} · {new Date(v.createdAt).toLocaleDateString()}</summary>
      <Suggestion item={v}/>
      <p>{v.description}</p><pre>{v.rules || 'No rules'}</pre>
    </details>)}
  </details>;
}

export function Templates() {
  const [scope,setScope] = useState<Scope>('site');
  const [archived,setArchived] = useState(false);
  const [catalog,setCatalog] = useState<Catalog>();
  const [suggestion,setSuggestion] = useState<Template['suggestedAuthorization']>();
  const [editor,setEditor] = useState<Template | 'new'>();
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const [notice,setNotice] = useState('');
  const [revision,reload] = useState(0);
  useEffect(() => {
    let active = true;
    void api<Catalog>(path+'?archived='+archived).then(value => {
      if (active) setCatalog(value);
    }, e => { if (active) setError(errorText(e)); });
    return () => { active = false; };
  },[archived,revision]);

  function show(next: Scope, archive: boolean) {
    setNotice(''); setError(''); setScope(next);
    if (archive !== archived) { setCatalog(undefined); setArchived(archive); }
  }
  async function write(url: string, body: unknown, method = 'POST') {
    setBusy(true); setError(''); setNotice('');
    try {
      const saved = await api<Template>(path+url,method,body);
      setEditor(undefined);
      show(saved.scope,false);
      setNotice(saved.archived ? 'Archived '+saved.name : 'Saved '+saved.name+' in '+labels[saved.scope]+' · v'+saved.version);
      setCatalog(undefined); reload(n => n+1);
    } catch (e) { setError(templateError(e)); }
    finally { setBusy(false); }
  }
  async function importFile(file: File) {
    setError(''); setNotice(''); setBusy(true);
    const content = await readTemplate(file);
    if (!content) { setBusy(false); setError('Choose a valid Synauta template JSON file up to 64 KB. Only a name, description, rules and an optional suggested level and rows are supported. Remove extra fields such as targets, exceptions or commands.'); return; }
    if (!window.confirm('Import “'+content.name+'” into '+labels[scope]+'? '+(scope === 'site' ? 'Everyone on this site can use it.' : 'Review its rules before use.'))) {
      setBusy(false); return;
    }
    await write('/import?scope='+scope,content);
  }

  const items = catalog?.templates.filter(t => t.scope === scope);
  const editable = scope === 'mine' || catalog?.canManageSite;
  if (editor) {
    const item = editor === 'new' ? undefined : editor;
    return <form className="settings-form templates" onSubmit={event => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      const content = {name:data.get('name'),description:data.get('description'),rules:data.get('rules'),suggestedAuthorization:suggestion};
      if (item) void write('/'+item.id,{...content,version:item.version},'PATCH');
      else void write('',{...content,scope});
    }}>
      <strong>{item ? 'Edit v'+item.version : 'Add template'} · {labels[scope]}</strong>
      <label>Name<input name="name" required pattern=".*\S.*" maxLength={120} defaultValue={item?.name} autoFocus/></label>
      <label>Description<textarea name="description" rows={2} maxLength={500} defaultValue={item?.description}/></label>
      <label>Rules<textarea name="rules" rows={12} maxLength={ROOM_RULES_MAX_LENGTH} defaultValue={item?.rules}/></label>
      <label className="pairing-confirm"><input type="checkbox" checked={!!suggestion}
        onChange={e => setSuggestion(e.target.checked ? {level:'balanced',rows:{}} : undefined)}/>
        Suggest an authorization level and rows. Only the room owner can apply them.</label>
      {suggestion && <AuthorizationField value={suggestion} change={setSuggestion}/>}
      <small>{scope === 'site' ? 'Everyone on this site can use these rules.' : 'Only you can use this template.'} Existing rooms keep their rules.</small>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="template-actions">
        <button type="button" disabled={busy} onClick={() => {setEditor(undefined); setError('');}}>Cancel</button>
        <button className="primary" disabled={busy}>Save template</button>
      </div>
    </form>;
  }
  return <div className="settings-form templates">
    <div className="template-actions">
      {(['site','mine'] as const).map(kind => <button key={kind} aria-pressed={scope === kind} disabled={busy}
        className={scope === kind ? 'primary' : ''} onClick={() => show(kind,archived)}>{labels[kind]}</button>)}
      <button disabled={busy} onClick={() => show(scope,!archived)}>{archived ? 'Show active' : 'Show archived'}</button>
    </div>
    <p className="small-note">{scope === 'mine' ? 'Only you can use these templates.' : 'Everyone can use Site templates. Only the operator can change them.'} Review rules before giving them to agents.</p>
    {editable && !archived && <div className="template-actions">
      <button disabled={busy} onClick={() => {setError(''); setSuggestion(undefined); setEditor('new');}}>Add template</button>
      <label>Import JSON<input type="file" accept=".json,application/json" disabled={busy} onChange={event => {
        const file = event.target.files?.[0]; event.target.value = '';
        if (file) void importFile(file);
      }}/></label>
    </div>}
    {notice && <p role="status">{notice}</p>}
    {error && <p className="error" role="alert">{error}</p>}
    {!items && !error && <p>Loading templates…</p>}
    {items?.length === 0 && <p>No {archived ? 'archived' : 'active'} templates here.</p>}
    {items?.map(item => <article key={item.id}>
      <strong>{item.name} · v{item.version}{archived && ' · Archived'}</strong>
      {item.description && <p className="small-note">{item.description}</p>}
      <details><summary>Rules</summary><pre>{item.rules || 'No rules'}</pre></details>
      <Suggestion item={item}/>
      {item.version > 1 && <History item={item}/>}
      <div className="template-actions">
        {editable && !archived && <button disabled={busy} onClick={() => {setError(''); setSuggestion(item.suggestedAuthorization); setEditor(item);}}>Edit</button>}
        <button disabled={busy} onClick={() => {
          const name = window.prompt('Name for your copy in Mine',('Copy of '+item.name).slice(0,120));
          if (name?.trim()) void write('/'+item.id+'/copy',{scope:'mine',name});
        }}>Copy to Mine</button>
        <a href={path+'/'+item.id+'/export'} download>Export</a>
        {editable && !archived && <button disabled={busy} className="text-button danger" onClick={() => {
          if (window.confirm('Archive “'+item.name+'”? Existing rooms keep their rules. You can copy an archive, but cannot restore it.'))
            void write('/'+item.id+'/archive',{version:item.version});
        }}>Archive</button>}
      </div>
    </article>)}
  </div>;
}
