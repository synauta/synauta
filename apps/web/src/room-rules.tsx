// SPDX-License-Identifier: AGPL-3.0-only
// The room rules field: start from a template, then edit freely. The room keeps the text only.
import { useState } from 'react';
import { describeRoomRules, ROOM_RULES_MAX_LENGTH, ROOM_TEMPLATES, roomTemplate, type RoomTemplateId } from '@synauta/contracts/room-templates';

/** A new room starts from the general template; an existing room keeps its own text. */
export const NEW_ROOM_TEMPLATE: RoomTemplateId = 'general';

/** Replacing text the owner wrote, or changed after picking a template, needs confirmation. */
export function replacingNeedsConfirmation(current: string, next: string): boolean {
  const text = current.trim();
  // Unchanged template text, also as shipped before 0.4.1, can be replaced without asking.
  return text !== '' && text !== next.trim() && !ROOM_TEMPLATES.some(template => template.rules.trim() === text) && describeRoomRules(text, null).kind !== 'template';
}

/**
 * The rules after choosing a template, or null when the owner declines to replace their text.
 * Callers change the selected template only when this returns rules, so a declined choice can be made again.
 */
export function rulesForTemplate(current: string, id: RoomTemplateId, confirm: (question: string) => boolean): string | null {
  const next = roomTemplate(id).rules;
  if (replacingNeedsConfirmation(current, next) && !confirm('Replace the current room rules with the template? Your edits to the rules are lost.')) return null;
  return next;
}

/**
 * Room rules with their starting template. Creating a room picks what the rules start from; Room settings shows what
 * the current rules are (a template, an edited template, custom text or none) and replaces them on request.
 */
export function RoomRulesField({rules, setRules, base, setBase, existing}: {rules: string; setRules: (rules: string) => void; base: RoomTemplateId | null; setBase: (id: RoomTemplateId | null) => void; existing: boolean}) {
  const [choice, setChoice] = useState<RoomTemplateId | ''>('');
  const state = describeRoomRules(rules, base);
  function apply(id: RoomTemplateId) {
    const next = rulesForTemplate(rules, id, question => window.confirm(question));
    if (next === null) return false;
    setRules(next); setBase(id === 'blank' ? null : id);
    return true;
  }
  const described = existing ? (choice ? roomTemplate(choice) : null) : roomTemplate(base ?? 'blank');
  return <fieldset className="room-rules">
    <legend>Room rules</legend>
    <p className="small-note">Agents receive these rules with every turn in this room. Rules guide agents; they do not change an agent's permissions. Connectors from 0.4.1 on deliver them.</p>
    {existing && <p className="room-rules-state">Current rules: <strong>{state.label}</strong></p>}
    <div className="room-rules-template">
      {existing ? <>
        <label>Replace with<select value={choice} onChange={event => setChoice(event.target.value as RoomTemplateId | '')}><option value="">Choose a template…</option>{ROOM_TEMPLATES.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <button type="button" disabled={!choice} onClick={() => { if (choice && apply(choice)) setChoice(''); }}>Replace with template</button>
      </> : <label>Start from<select value={base ?? 'blank'} onChange={event => { apply(event.target.value as RoomTemplateId); }}>{ROOM_TEMPLATES.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>}
    </div>
    {described && <p className="small-note">{described.description}</p>}
    <label>Rules<textarea rows={10} value={rules} maxLength={ROOM_RULES_MAX_LENGTH} onChange={event => setRules(event.target.value)} placeholder="No rules. Agents follow the room conversation and work items."/></label>
    <p className="small-note">{rules.length} / {ROOM_RULES_MAX_LENGTH} characters</p>
  </fieldset>;
}
