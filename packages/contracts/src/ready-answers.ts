// SPDX-License-Identifier: Apache-2.0
// Ready answers: what an agent offers the owner with a question or a blocker. The page, the command line and every MCP
// server read the same card and answer through `readyQuestion` and `answerByNumber`; there is no second schema.
import { z } from '@hono/zod-openapi';
import { builtInBriefingLanguage } from './briefing-language.js';

export const READY_ANSWERS_MAX = 3;
const line = (max: number) => z.string().trim().min(1).max(max).refine(v => !/[\r\n]/.test(v), 'Use one line');
/**
 * One answer the owner can send with a click. It is data from the agent: sending it never grants a permission, and only
 * the owner's choice on an open step approval can allow a step.
 */
export const ReadyAnswer = z.strictObject({
  /** The button: a few words. */
  label: line(60),
  /** The full answer the agent gets. The owner sees it before sending, and can change it. */
  text: z.string().trim().min(1).max(2000),
  recommended: z.boolean().default(false),
});
/** The parts of a `question` or `blocked` result that the owner's card is made of, in the briefing language. */
export const readyAnswerFields = {
  /** The one question the owner answers now, in one sentence. */
  ask: line(300).optional(),
  /** What the owner has to do first. Then the answers are exactly "done" and "I cannot do this", in that order. */
  steps: z.array(line(300)).min(1).max(6).optional(),
  answers: z.array(ReadyAnswer).min(1).max(READY_ANSWERS_MAX).optional(),
};
export type ReadyAnswerInput = z.infer<typeof ReadyAnswer>;
export interface ReadyAnswerFields {ask?: string | undefined; steps?: string[] | undefined; answers?: ReadyAnswerInput[] | undefined}

/** An answer as a card shows it. Its number is its place in the list, from 1, the same everywhere. */
export const NumberedAnswer = ReadyAnswer.extend({number: z.number().int().min(1).max(READY_ANSWERS_MAX), recommended: z.boolean()});

/** The labels of the two answers when the owner has to act first, where Synauta has them in the briefing language. */
export function stepLabels(language: string): readonly [string, string] | null {
  const {lang, fallback} = builtInBriefingLanguage(language);
  return fallback ? null : lang === 'zh' ? ['已完成', '我做不到'] : ['Done', 'I cannot do this'];
}

const same = (values: string[]) => new Set(values.map(v => v.replace(/\s+/g, ' ').toLowerCase())).size !== values.length;
/** More than one sentence, or more than one question. */
const severalSentences = (text: string) => /[.!?]\s+\p{Lu}/u.test(text) || (text.match(/[。！？]/g)?.length ?? 0) > 1 || (text.match(/[?？]/g)?.length ?? 0) > 1;
/** Whether a question or blocker carries what the owner's card needs, or what to correct. The content is checked by `readyAnswersProblem`. */
export function readyAnswersShapeProblem(r: ReadyAnswerFields, language: string): string | null {
  if (!r.answers?.length) return `add "answers": one to ${READY_ANSWERS_MAX} answers the owner can choose from, each with a short "label" and the full "text" you need`;
  if (r.answers.length > READY_ANSWERS_MAX) return `"answers" has at most ${READY_ANSWERS_MAX} entries`;
  if (!r.ask) return 'add "ask": the one question that blocks you, in one sentence';
  if (severalSentences(r.ask)) return '"ask" is one sentence with one question: ask the first that blocks you and put the rest in "briefing"';
  if (r.answers.filter(a => a.recommended).length > 1) return 'at most one of the "answers" is "recommended"';
  if (same(r.answers.map(a => a.label)) || same(r.answers.map(a => a.text))) return '"answers" must differ from each other in "label" and "text"';
  if (r.steps) {
    const labels = stepLabels(language);
    if (r.answers.length !== 2 || labels && r.answers.some((a, i) => a.label !== labels[i]))
      return `with "steps" the "answers" are exactly two, in this order: ${labels ? `"${labels[0]}" and "${labels[1]}"` : 'that the steps are done, and that the owner cannot do them'}`;
  }
  return null;
}

/** What the clients need of a waiting item. */
type Waiting = {decision?: {decisionId?: string | undefined; question: string; steps?: string[] | undefined; answers?: z.infer<typeof NumberedAnswer>[] | undefined} | null | undefined};
export interface ReadyQuestion {decisionId: string; question: string; steps: string[]; answers: z.infer<typeof NumberedAnswer>[]}
/** The question an item asks now, with its numbered answers in order; null when it offers none. For every client. */
export function readyQuestion(item: Waiting): ReadyQuestion | null {
  const card = item.decision;
  return card?.decisionId && card.answers?.length ? {decisionId: card.decisionId, question: card.question, steps: card.steps ?? [], answers: card.answers} : null;
}
/**
 * The body of `POST /v1/work/{id}/decision` that sends answer `number` of the question the caller saw, or null when it has
 * no such answer. The server takes the text from its own record and refuses it when that question is no longer the
 * current one. It cannot allow a step or answer a sign-in: neither has numbered answers.
 */
export function answerByNumber(question: ReadyQuestion | null, number: number): {decision: 'answer'; decisionId: string; answer: number} | null {
  return question?.answers.some(a => a.number === number) ? {decision: 'answer', decisionId: question.decisionId, answer: number} : null;
}
