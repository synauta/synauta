// SPDX-License-Identifier: AGPL-3.0-only
import {useEffect, useState} from 'react';
import {ROOM_RULES_MAX_LENGTH, type Room} from '@synauta/contracts';
import {AuthorizationField} from './authorization.js';
import {api, errorText} from './api.js';
import {templateError, type Catalog, type Template} from './templates.js';

type Preview = {
  latest: Template; fromVersion: number; rules: string;
  difference: {line: number; removed: string[]; added: string[]};
};
type Draft = {rules: string; base: Template | null; confirmed?: boolean};
export function startRules(templates: Template[]): Draft {
  const base = templates.find(t => t.id === 'general') ?? null;
  return {rules:base?.rules ?? '',base};
}
export function chooseRules(current: Draft, base: Template | null, confirm: (message: string) => boolean): Draft {
  const rules = base?.rules ?? '';
  if (current.rules !== rules && current.rules !== (current.base?.rules ?? '') &&
    !confirm('Replace the current rules? Your edits will be lost.')) return current;
  return {rules,base};
}

export function roomAuthorization(draft: Draft | undefined, manual: Room['authorization']) {
  return draft?.confirmed && draft.base?.suggestedAuthorization || manual;
}

export function rulesPayload(draft: Draft, saved?: Pick<Room,'rules' | 'rulesTemplate'>) {
  const {rules,base} = draft;
  if (saved && (base?.id ?? null) === saved.rulesTemplate) return saved.rules === rules ? {} : {rules};
  return {rules,rulesTemplate:base?.id ?? null,...base && {rulesTemplateVersion:base.version}};
}

export function useRoomRules(roomId: string | undefined) {
  // Keep the version shown when settings opened, even if the room feed refreshes.
  const [saved,setSaved] = useState<Room>();
  const [draft,setDraft] = useState<Draft>();
  const [templates,setTemplates] = useState<Template[]>([]);
  const [preview,setPreview] = useState<Preview | null>(null);
  const [updateError,setUpdateError] = useState('');
  const [error,setError] = useState('');
  const [busy,setBusy] = useState(false);
  const [notice,setNotice] = useState('');
  const [attempt,retry] = useState(0);
  useEffect(() => {
    let active = true;
    async function load() {
      const [{templates},room] = await Promise.all([
        api<Catalog>('/v1/templates'),
        roomId ? api<Room>('/v1/rooms/'+roomId) : undefined,
      ]);
      if (!active) return;
      const [versions,update] = await Promise.all([
        room?.rulesTemplate ? api<Template[]>('/v1/templates/'+room.rulesTemplate+'/versions') : [],
        room?.rulesTemplate ? api<Preview | null>('/v1/rooms/'+room.id+'/template-update') : null,
      ]);
      if (!active) return;
      const base = versions.find(t => t.version === room?.rulesTemplateVersion) ?? null;
      setSaved(room); setTemplates(templates);
      setDraft(room ? {rules:room.rules,base} : startRules(templates));
      setPreview(update);
    }
    void load().catch(e => { if (active) setError(errorText(e)); });
    return () => { active = false; };
  },[roomId,attempt]);

  async function take(update: Preview) {
    if (!saved || !draft || !window.confirm('Apply v'+update.latest.version+' now? This replaces the saved room rules, including any local edits.')) return;
    setBusy(true); setError(''); setNotice(''); setUpdateError('');
    try {
      const {latest,fromVersion,rules} = update;
      const result = await api<Room>('/v1/rooms/'+saved.id+'/template-update','POST',{id:latest.id,version:latest.version,fromVersion,rules});
      setTemplates(items => items.map(item => item.id === latest.id ? latest : item));
      setDraft({rules:result.rules,base:latest}); setPreview(null); setSaved(result);
      setNotice('Room rules updated to v'+result.rulesTemplateVersion+'.');
    } catch (e) { setUpdateError(templateError(e)); }
    finally { setBusy(false); }
  }
  async function saveTemplate() {
    const name = window.prompt('Name for the template in Mine',saved?.title.slice(0,120))?.trim();
    if (!draft || !name) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const item = await api<Template>('/v1/templates','POST',{scope:'mine',name,description:'',rules:draft.rules});
      setTemplates(previous => [...previous,item]); setNotice('Saved '+item.name+' in Mine.');
    } catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  }
  const current = saved?.id === roomId ? draft : undefined;
  return {draft:current,setDraft,templates,preview,error,updateError,notice,busy,saved,take,saveTemplate,
    retry:() => {setError(''); retry(n => n+1);},payload:current && rulesPayload(current,saved)};
}

export function RoomRulesField({model,disabled}: {
  model: ReturnType<typeof useRoomRules>; disabled: boolean;
}) {
  const [choice,setChoice] = useState('');
  const {saved,draft,setDraft,templates,preview,error,notice,busy} = model;
  if (!draft) return error ? <p role="alert">{error} <button type="button" onClick={model.retry}>Retry templates</button></p> : <p>Loading room rules…</p>;
  const {base,rules} = draft;
  const edited = base && base.rules !== rules;
  const dirty = saved && (saved.rules !== rules || (base?.id ?? null) !== saved.rulesTemplate);
  const selected = templates.find(t => t.id === choice);
  const options = (['site','mine'] as const).map(scope => <optgroup key={scope} label={scope === 'site' ? 'Site' : 'Mine'}>
    {templates.filter(t => t.scope === scope && (!saved || t.id !== saved.rulesTemplate || t.version === saved.rulesTemplateVersion))
      .map(t => <option key={t.id} value={t.id}>{t.name} · v{t.version}</option>)}
  </optgroup>);
  function apply(id: string) {
    if (!draft) return;
    const next = chooseRules(draft,templates.find(t => t.id === id) ?? null,message => window.confirm(message));
    if (next !== draft) { setDraft(next); setChoice(''); }
  }
  return <fieldset className="room-rules" disabled={busy || disabled}>
    <legend>Room rules</legend>
    <p className="small-note">Agents receive these rules with every turn. Rules guide agents and do not change their permissions.</p>
    {saved && <p className="room-rules-state">Current rules: <strong>{base ? base.name+' · v'+base.version+(base.archived ? ' (archived)' : '')+(edited ? ' (edited)' : '') : rules ? 'Custom' : 'No rules'}</strong></p>}
    {preview && <section className="template-update">
      <strong>{preview.latest.name} · v{preview.fromVersion} → v{preview.latest.version}</strong>
      {dirty ? <p role="alert">You have unsaved changes. Save or undo them before reviewing this update.</p>
        : preview.rules !== rules || preview.fromVersion !== base?.version || preview.latest.id !== base.id
        ? <p role="alert">Room rules have changed. Reopen settings to review them.</p>
        : <>
          {edited && <p role="alert">You edited these rules. Applying the update will replace your edits.</p>}
          <Difference difference={preview.difference}/>
          <button type="button" className="primary" onClick={() => void model.take(preview)}>Apply v{preview.latest.version} now</button>
        </>}
      {model.updateError && <p className="error" role="alert">{model.updateError}</p>}
    </section>}
    <div className="room-rules-template">
      {saved ? <>
        <label>Replace with<select value={choice} onChange={event => setChoice(event.target.value)}><option value="">Choose a template…</option>{options}</select></label>
        <button type="button" disabled={!selected} onClick={() => apply(choice)}>Replace with template</button>
      </> : <label>Start from<select value={base?.id ?? ''} onChange={event => apply(event.target.value)}><option value="">No template</option>{options}</select></label>}
    </div>
    <p className="small-note">{(saved ? selected : base)?.description}</p>
    <label>Rules<textarea rows={10} value={rules} maxLength={ROOM_RULES_MAX_LENGTH} onChange={event => setDraft({...draft,rules:event.target.value})} placeholder="No rules. Agents follow the room conversation and work items."/></label>
    <p className="small-note">{rules.length} / {ROOM_RULES_MAX_LENGTH} characters</p>
    {saved && <button type="button" onClick={() => void model.saveTemplate()}>Save as template</button>}
    {base?.suggestedAuthorization && <>
      <AuthorizationField value={base.suggestedAuthorization}/>
      <label className="pairing-confirm"><input type="checkbox" checked={!!draft.confirmed}
        onChange={e => setDraft({...draft,confirmed:e.target.checked})}/>
        Use this suggestion when I {saved ? 'save changes' : 'create the room'}.</label>
      {!draft.confirmed && <small>Otherwise the settings below apply{!saved && ' (Balanced by default)'}.</small>}
    </>}
    {error && <p className="error" role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
  </fieldset>;
}

function Difference({difference}: {difference: Preview['difference']}) {
  const {line,removed,added} = difference;
  if (!removed.length && !added.length) return <p>The rules are identical.</p>;
  return <div>
    <p>Changes from line {line}</p>
    {!!removed.length && <pre className="removed">{removed.map(s => '− '+s).join('\n')}</pre>}
    {!!added.length && <pre className="added">{added.map(s => '+ '+s).join('\n')}</pre>}
  </div>;
}
