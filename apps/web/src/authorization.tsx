// SPDX-License-Identifier: AGPL-3.0-only
// C1: the table of what a room does by itself, what asks and what is not allowed.
import { useEffect, useState } from 'react';
import { AUTHORIZATION_ROWS, PROJECT_CODE_WARNING, AuthorizationLevel, AuthorizationRow, authorizationValue, ExceptionRow, publicText, rowChoices, type AuthorizationValue, type Room, type RoomAuthorization } from '@synauta/contracts';
import { api, errorText } from './api.js';
import { permissionText, type PermissionText } from './permission-text.js';

const valueLabel = (t: PermissionText, row: AuthorizationRow, value: AuthorizationValue) => value === 'automatic' ? t.rows[row].automatic ?? t.values.automatic : t.values[value];

/** The room's table, in the room's language. Each row has a short mark for who makes it hold, explained once above the rows. */
export function AuthorizationField({value, change, language}: {value: RoomAuthorization; change?: (next: RoomAuthorization) => void; language?: string}) {
  const t = permissionText(language), w = t.table;
  const set = (row: AuthorizationRow, next: AuthorizationValue) => {
    const rows = {...value.rows, [row]: next};
    // Only a difference from the level is a change.
    if (next === AUTHORIZATION_ROWS[row].levels[value.level]) delete rows[row];
    change?.({...value, rows});
  };
  const changed = Object.keys(value.rows).length;
  return <fieldset className="authorization" lang={t.lang === 'zh' ? 'zh-CN' : undefined}>
    <legend>{change ? w.legend : `${w.suggested} · ${t.levels[value.level]}`}</legend>
    {change && <label>{w.level}<select value={value.level} onChange={e => change({level: e.target.value as AuthorizationLevel, rows: {}})}>
      {AuthorizationLevel.options.map(level => <option key={level} value={level}>{t.levels[level]}</option>)}</select>
      <small className="small-note">{w.levelNote(changed)}</small></label>}
    <p className="small-note">{w.automatic}</p>
    <dl className="authorization-marks" aria-label={w.marksTitle}>{Object.values(w.marks).map(([mark, meaning]) =>
      <div key={mark}><dt><span className="authorization-mark">{mark}</span></dt><dd>{meaning}</dd></div>)}</dl>
    <ul>{AuthorizationRow.options.map(row => {
      const info = AUTHORIZATION_ROWS[row], words = t.rows[row], choices = rowChoices(row), id = `authorization-${row}`;
      const current = authorizationValue(value, row);
      return <li key={row}>
        {change ? <>
          <label htmlFor={id}>{words.label}{value.rows[row] && <em> · {w.changed}</em>}</label>
          <select id={id} aria-describedby={id + '-note'} value={current} disabled={choices.length < 2} onChange={e => set(row, e.target.value as AuthorizationValue)}>
            {choices.map(v => <option key={v} value={v}>{valueLabel(t, row, v)}</option>)}</select>
        </> : <>
          <span>{words.label}</span>
          <strong>{valueLabel(t, row, current)}
            {current !== info.levels.balanced && <em> · {w.balancedUses(valueLabel(t, row, info.levels.balanced))}</em>}
          </strong>
        </>}
        <small id={change ? id + '-note' : undefined}><span className="authorization-mark"><span className="sr-only">{w.marksTitle}{t.lang === 'zh' ? '：' : ': '}</span>{w.marks[info.enforced][0]}</span>{words.note && ` ${words.note}`}</small>
      </li>;
    })}</ul>
  </fieldset>;
}

export const NoRepository = () => <p role="note">This room has no repository, so no agent step is allowed by rule and each one asks you. <a href="#room-repository" onClick={e => {
  e.preventDefault(); const field = document.querySelector<HTMLElement>('#room-repository select'); field?.scrollIntoView({block: 'center'}); field?.focus();
}}>Choose the repository</a></p>;
/** Every allowance of the room, with who allowed it and when. An allowance for one work item ends with the item. */
export function Allowances({room, busy, withdraw}: {room: Room; busy: boolean; withdraw: (id: string) => void}) {
  if (!room.exceptions.length) return <p className="muted">None.</p>;
  return <ul>{room.exceptions.map(e => <li key={e.id}>
      <span><strong>{e.target}</strong>{e.repository && ` · ${e.repository}`}{e.version && ` · version ${e.version}`}<small>{e.row === 'own_work'
        ? `${e.itemCode ? `Only in ${e.itemCode}, until it ends` : 'In every item of this room'}${e.bindingId && e.bindingId !== room.repositoryBindingId ? ' · no effect now, because the room uses another repository' : authorizationValue(room.authorization, 'own_work') !== 'automatic' ? ` · no effect now, because “${AUTHORIZATION_ROWS.own_work.label}” asks you` : ''} · ${PROJECT_CODE_WARNING}`
        : `${AUTHORIZATION_ROWS[e.row].label}${authorizationValue(room.authorization, e.row) !== 'ask' ? ' · no effect now, because the action does not ask' : ''}`}
        {' · '}Allowed by {e.allowedBy}, <time dateTime={e.createdAt}>{new Date(e.createdAt).toLocaleString()}</time></small></span>
      <button type="button" disabled={busy} aria-label={`Withdraw ${e.target}`} onClick={() => withdraw(e.id)}>Withdraw</button></li>)}</ul>;
}
/** The room's named exceptions. Each change applies at once; the table above is saved with the form. */
export function AuthorizationExceptions({roomId}: {roomId: string}) {
  const [room, setRoom] = useState<Room | null>(null), [row, setRow] = useState<ExceptionRow | ''>(''), [target, setTarget] = useState(''), [version, setVersion] = useState('');
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const run = (step: Promise<Room>, done?: () => void) => { setBusy(true); setError(''); void step.then(r => { setRoom(r); done?.(); }, x => setError(errorText(x))).finally(() => setBusy(false)); };
  useEffect(() => run(api<Room>(`/v1/rooms/${roomId}`)), [roomId]);
  const asking = room ? ExceptionRow.options.filter(r => authorizationValue(room.authorization, r) === 'ask') : [];
  return <section className="authorization-exceptions">
    <h3>What you allowed</h3>
    {room && !room.repositoryBindingId && <NoRepository/>}
    <p className="small-note">Commands that you allowed on a permission card or a goal page, and actions that are automatic for one exact target, such as a test environment. A changed goal always asks. A release also needs every check and acceptance to pass, and the maker to say how the previous version is restored.</p>
    {error && <p className="error" role="alert">{error}</p>}
    {room && <Allowances room={room} busy={busy} withdraw={id => run(api<Room>(`/v1/rooms/${roomId}/authorization-exceptions/${id}`, 'DELETE'))}/>}
    {asking.length > 0 && <form className="settings-form" onSubmit={e => { e.preventDefault(); if (row) run(api<Room>(`/v1/rooms/${roomId}/authorization-exceptions`, 'POST', {row, target, ...row === 'release' && version.trim() ? {version} : {}}), () => { setTarget(''); setVersion(''); }); }}>
      <label>Action<select required value={row} onChange={e => setRow(e.target.value as ExceptionRow)}><option value="">Choose an action</option>{asking.map(r => <option key={r} value={r}>{AUTHORIZATION_ROWS[r].label}</option>)}</select></label>
      <label>{row === 'share' ? 'Repository (into next)' : row === 'release' ? 'Destination, exactly as in the finish instruction' : 'Exact target'}<input required maxLength={300} value={target} placeholder={row === 'share' ? 'example/app' : 'test.example.com'} onChange={e => setTarget(e.target.value)}/></label>
      {row === 'release' && <label>Version<input maxLength={100} value={version} placeholder="1.2.0" onChange={e => setVersion(e.target.value)}/><small className="small-note">The finish instruction must read “Release VERSION to DESTINATION”. Leave this empty only for a test environment: agents may then deploy there to try their work, and it authorizes no release.</small></label>}
      <button disabled={busy}>Allow for this target</button>
    </form>}
  </section>;
}

/** What an automatic step changed, and the row that allowed it. */
export function automaticDetail(detail: Record<string, unknown>) {
  const row = AuthorizationRow.safeParse(detail.row);
  return [row.success ? `Allowed by: ${AUTHORIZATION_ROWS[row.data].label}` : '', scope(detail)].filter(Boolean).join(' · ');
}
function scope(detail: Record<string, unknown>) {
  if (Array.isArray(detail.names)) return detail.names.map(n => publicText(String(n), 200)).join(', ');
  if (Array.isArray(detail.items)) return `${detail.items.length} parts`;
  if (!detail.before || !detail.after) return '';
  const before = detail.before as Record<string, number>, after = detail.after as Record<string, number>;
  const labels = {rounds: 'Rounds', turns: 'Turns', seconds: 'Seconds', costUsd: 'Budget (USD)'};
  return Object.entries(labels).filter(([key]) => before[key] !== after[key]).map(([key, label]) => `${label} ${before[key]} → ${after[key]}`).join(' · ');
}
