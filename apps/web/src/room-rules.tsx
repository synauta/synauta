// SPDX-License-Identifier: AGPL-3.0-only
// The room rules field: start from a template, then edit freely. The room keeps the text only.
import { useState } from 'react';
import { ROOM_RULES_MAX_LENGTH, ROOM_TEMPLATES, roomTemplate, type RoomTemplateId } from '@synauta/contracts/room-templates';

/** A new room starts from the general template; an existing room keeps its own text. */
export const NEW_ROOM_TEMPLATE: RoomTemplateId = 'general';

/** Replacing text the owner wrote, or changed after picking a template, needs confirmation. */
export function replacingNeedsConfirmation(current: string, next: string): boolean {
  const text = current.trim();
  return text !== '' && text !== next.trim() && !ROOM_TEMPLATES.some(template => template.rules.trim() === text);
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

export function RoomRulesField({rules, setRules, existing}: {rules: string; setRules: (rules: string) => void; existing: boolean}) {
  const [template, setTemplate] = useState<RoomTemplateId>(existing ? 'general' : NEW_ROOM_TEMPLATE);
  const chosen = roomTemplate(template);
  function apply(id: RoomTemplateId) {
    const next = rulesForTemplate(rules, id, question => window.confirm(question));
    if (next === null) return;
    setTemplate(id); setRules(next);
  }
  return <fieldset className="room-rules">
    <legend>Room rules</legend>
    <p className="small-note">Agents receive these rules with every turn in this room. Rules guide agents; they do not change an agent's permissions. Connectors from 0.4.1 on deliver them.</p>
    <div className="room-rules-template">
      <label>{existing ? 'Template' : 'Start from'}<select value={template} onChange={event => { const id = event.target.value as RoomTemplateId; if (existing) setTemplate(id); else apply(id); }}>{ROOM_TEMPLATES.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      {existing && <button type="button" onClick={() => apply(template)}>Replace with template</button>}
    </div>
    <p className="small-note">{chosen.description}</p>
    <label>Rules<textarea rows={10} value={rules} maxLength={ROOM_RULES_MAX_LENGTH} onChange={event => setRules(event.target.value)} placeholder="No rules. Agents follow the room conversation and work items."/></label>
    <p className="small-note">{rules.length} / {ROOM_RULES_MAX_LENGTH} characters</p>
  </fieldset>;
}
