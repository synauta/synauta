// SPDX-License-Identifier: AGPL-3.0-only
// Briefings for the owner (P6): shown first wherever work stops for the owner, above the technical detail.
import { useState, type ReactNode } from 'react';
import type { WorkItem } from '@synauta/contracts';
import { LongText } from './owner-card.js';
import { BRIEFING_LANGUAGES, BRIEFING_LANGUAGE_PATTERN, briefingHeadings, builtInBriefingLanguage, renderedBriefingLanguage } from '@synauta/contracts/briefing-language';

export type BriefingValue = NonNullable<WorkItem['briefing']>;

/** Who wrote the briefing, in product language. */
export function briefingSource(briefing: BriefingValue, name: (participantId: string) => string): string {
  if (briefing.reason === 'reviews' && !briefing.fallback) return `Briefing from the reviewers${briefing.source === 'system' ? `, completed by Synauta for a reviewer whose connector cannot send one${builtInBriefingLanguage(briefing.language).fallback ? ` (Synauta's own parts are in English: no built-in ${briefing.language} text)` : ''}` : ''}`;
  if (briefing.source === 'agent') return `Briefing from ${briefing.participantId ? name(briefing.participantId) : 'the agent'}`;
  return `Briefing built by Synauta from what is known${briefing.fallback ? ` (no built-in ${briefing.language} text, shown in English)` : ''}`;
}

/** Synauta's own briefings whose decision only names the options, which the card has as buttons. The others say what to check or repair first. */
const ONLY_OPTIONS = ['missed_steps', 'limit', 'legacy_connector', 'plan_limit', 'plan_lead_ask', 'plan_milestone', 'plan_paused', 'plan_item_ended', 'plan_status'];
/** Whether a card asks its question in place of the briefing's own list of options. */
export function asksInstead(briefing: BriefingValue | null | undefined): boolean {
  return briefing?.source === 'system' && (ONLY_OPTIONS.includes(briefing.reason ?? '') || briefing.reason === 'turn_failed' && /^(Choose one: |请选择：)/.test(briefing.decision));
}

/**
 * The parts of a briefing, in order, marked with the language they are written in: long ones as a summary that opens.
 * On a card (`question`), Synauta's own text neither lists the options nor says what happens next: each button says that itself.
 */
export function BriefingCard({briefing, name = () => 'the agent', question}: {briefing: BriefingValue; name?: (participantId: string) => string; question?: string}) {
  const language = renderedBriefingLanguage(briefing), h = briefingHeadings(language), deciding = question !== undefined;
  // The reviewers' briefing starts with one line by Synauta that lists the options; the reviewers' own words follow.
  const decision = !deciding ? briefing.decision : asksInstead(briefing) ? question || briefing.decision : briefing.reason === 'reviews' ? briefing.decision.slice(briefing.decision.indexOf('\n') + 1) : briefing.decision;
  const part = (heading: string, text: string) => <div className="briefing-part"><strong>{heading}</strong><LongText text={text}/></div>;
  return <section className={`briefing ${briefing.source}`} aria-label="Briefing" lang={language}>
    <small className="muted briefing-source" lang="en">{briefingSource(briefing, name)}</small>
    {part(h.done, briefing.done)}
    {part(h.problems, briefing.problems)}
    {part(h.decision, decision)}
    {!(deciding && briefing.source === 'system') && part(h.next, briefing.next)}
  </section>;
}

/** Technical detail kept available below a briefing. */
export function TechnicalDetail({children, open = false}: {children: ReactNode; open?: boolean}) {
  return <details className="technical-detail" open={open}><summary>Technical detail</summary>{children}</details>;
}

/** The room's briefing language, in room settings and when creating a room. */
export function BriefingLanguageField({value, onChange}: {value: string; onChange: (tag: string) => void}) {
  const known = BRIEFING_LANGUAGES.some(l => l.tag === value);
  const [other, setOther] = useState(!known);
  const valid = BRIEFING_LANGUAGE_PATTERN.test(value);
  return <div className="briefing-language">
    <label>Briefing language
      <select value={other ? 'other' : value} onChange={e => { if (e.target.value === 'other') setOther(true); else { setOther(false); onChange(e.target.value); } }}>
        {BRIEFING_LANGUAGES.map(l => <option key={l.tag} value={l.tag}>{l.name}</option>)}
        <option value="other">Other (language tag)…</option>
      </select></label>
    {other && <label>Language tag<input value={value} onChange={e => onChange(e.target.value.trim())} required pattern={BRIEFING_LANGUAGE_PATTERN.source} placeholder="for example pt-PT or sv" aria-invalid={!valid}/></label>}
    <p className="small-note">When work stops for you, agents write a short briefing in this language: what was done, problems and what was not checked, what you need to decide, and what happens next. Code, commits, documentation and handoffs between agents keep the project's language.</p>
  </div>;
}
