// SPDX-License-Identifier: AGPL-3.0-only
// The answers an agent offers with its question. Each is a button with the whole text it sends below it, which can be
// changed first. They are data from the agent: sending one never grants a permission.
import { useId, useState, type ReactNode } from 'react';
import type { WorkItem } from '@synauta/contracts';
import { builtInBriefingLanguage } from '@synauta/contracts/briefing-language';
import { useDecisionDraft } from './decision-state.js';

type Answer = NonNullable<NonNullable<WorkItem['decision']>['answers']>[number];
const TEXT = {
  en: {details: 'Details', first: 'Do this first', recommended: 'recommended', sends: 'Sends', edit: 'Edit', yours: 'Your answer', send: 'Send', empty: 'Write an answer first',
    grants: 'An answer is text for the agent. It does not allow a step of its program.'},
  zh: {details: '详情', first: '请先完成', recommended: '推荐', sends: '发送内容', edit: '修改', yours: '你的回答', send: '发送', empty: '请先写回答',
    grants: '回答只是发给代理的文字，不会允许它的程序执行任何步骤。'},
};
export const answerText = (language: string) => { const {lang} = builtInBriefingLanguage(language); return {...TEXT[lang], lang}; };

/** Everything that explains the question, folded under it. */
export function AnswerDetails({language, children}: {language: string; children: ReactNode}) {
  return <details className="answer-details"><summary>{answerText(language).details}</summary>{children}</details>;
}

function ReadyAnswer({answer, draft, language, busy, send, maxLength}: {maxLength: number; answer: Answer; draft: string; language: string; busy: boolean; send: (text: string) => void}) {
  const t = answerText(language), id = useId(), [stored, setStored] = useDecisionDraft(draft), [editing, setEditing] = useState(false);
  // Marked, so that a text the owner emptied is not the agent's again.
  const text = stored ? stored.slice(1) : answer.text;
  return <li>
    <button type="button" className={answer.recommended ? 'primary' : ''} disabled={busy || !text.trim()} title={text.trim() ? undefined : t.empty} aria-describedby={id} onClick={() => send(text)}>{answer.label}{answer.recommended && <span className="answer-recommended"> ({t.recommended})</span>}</button>
    <div className="answer-sends"><small className="muted" lang={t.lang}>{t.sends}:</small>
      {editing || stored ? <textarea id={id} aria-label={`${t.sends}: ${answer.label}`} value={text} onChange={e => setStored('=' + e.target.value)} rows={3} maxLength={maxLength}/>
        : <><p className="pre" id={id}>{text}</p><button type="button" className="text-button" aria-label={`${t.edit}: ${answer.label}`} disabled={busy} onClick={() => setEditing(true)}>{t.edit}</button></>}</div>
  </li>;
}

/** The agent's answers in order, then the owner's own words. `draftKey` is the decision's, so the room and the Inbox share what is typed. */
export function ReadyAnswers({answers, steps = [], other, choices = [], draftKey, language, busy, note, setNote, noteNeeded = false, grantsNote = true, send, maxLength = 6000}: {
  maxLength?: number;
  answers: readonly Answer[]; steps?: readonly string[] | undefined; /** The option for the owner's own words. */ other?: {label: string; leadsTo: string} | undefined;
  /** Plain answers of an older connector, to fill the field with. */ choices?: readonly string[] | undefined;
  draftKey: string; language: string; busy: boolean; note: string; setNote: (text: string) => void; /** Another option of the card needs a note. */ noteNeeded?: boolean; grantsNote?: boolean; send: (text: string) => void;
}) {
  const t = answerText(language), id = useId(), [opened, setOpened] = useState(false), open = opened || Boolean(note) || noteNeeded || choices.length > 0;
  return <div className="ready-answers" lang={language}>
    {steps.length > 0 && <div className="answer-steps"><strong lang={t.lang}>{t.first}</strong><ol>{steps.map((step, i) => <li key={i}>{step}</li>)}</ol></div>}
    <ul className="decision-options">{answers.map(a => <ReadyAnswer key={a.number} maxLength={maxLength} answer={a} draft={`${draftKey}/answer/${a.number}`} language={language} busy={busy} send={send}/>)}
      {other && <li>
        <button type="button" lang={t.lang} aria-expanded={open} aria-controls={id} disabled={busy || open} onClick={() => setOpened(true)}>{other.label}</button>
        {open ? <div className="answer-sends" id={id}>
          {choices.length > 0 && <div className="answer-options" role="group" aria-label="Answers the agent offers">{choices.map((c, i) => <button key={i} type="button" aria-pressed={note === c} className={note === c ? 'selected' : ''} onClick={() => setNote(c)}>{c}</button>)}</div>}
          <textarea autoFocus={opened} aria-label={t.yours} value={note} onChange={e => setNote(e.target.value)} rows={3} maxLength={6000}/>
          <button type="button" lang={t.lang} disabled={busy || !note.trim()} title={note.trim() ? undefined : t.empty} onClick={() => send(note)}>{t.send}</button></div>
          : <small className="muted" lang={t.lang}>{other.leadsTo}</small>}</li>}
    </ul>
    {grantsNote && <p className="small-note" lang={t.lang}>{t.grants}</p>}
  </div>;
}
