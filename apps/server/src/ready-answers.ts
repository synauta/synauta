// SPDX-License-Identifier: AGPL-3.0-only
// What a waiting question keeps of an agent's ready answers, and the one answer Synauta can offer for a connector that
// sends none.
import { readyAnswersProblem, type ReadyAnswerInput, type TurnResultInput } from '@synauta/contracts';
import { builtInLanguage } from './briefing.js';

type Asking = Extract<TurnResultInput, {type: 'question' | 'blocked'}>;
const RECOMMENDS = /\brecommend(?:ed|s|ation)?\b|\bI suggest\b|建议|推荐/i;
const NOT = /\b(?:not|never|no|cannot|without)\b|n't\b|不建议|不推荐|[没无]有?(?:建议|推荐)/i;

/** The sentence in which an agent without `ready-answers` says what it recommends, in its own words; null when it does not. */
export function recommendationIn(texts: readonly string[]): string | null {
  for (const text of texts) for (const sentence of text.split(/(?<=[.!?])\s+|(?<=[。！？])|\n+/))
    if (RECOMMENDS.test(sentence) && !NOT.test(sentence) && !/[?？]\s*$/.test(sentence)) return sentence.trim().slice(0, 600);
  return null;
}

/** The parts of a waiting question or blocker that its card is made of. */
export function askedOf(result: Asking, language: string): {ask?: string; steps?: string[]; answers?: ReadyAnswerInput[]} {
  if (result.answers?.length) return {...result.ask ? {ask: result.ask} : {}, ...result.steps ? {steps: result.steps} : {}, answers: result.answers};
  const said = recommendationIn([...result.briefing ? [result.briefing.decision] : [], ...result.type === 'question' ? [result.question, ...result.options] : [result.needed, result.reason]]);
  if (!said) return {};
  // The owner sees which recommendation the agent is told to follow. One that quotes a personal link or a secret is not offered.
  const [label, colon] = builtInLanguage(language).lang === 'zh' ? ['按你的建议继续', '：'] : ['Continue as you recommend', ': '];
  const answers = [{label, text: `${label}${colon}“${said}”`, recommended: false}];
  return readyAnswersProblem({ask: label, answers}, language) ? {} : {answers};
}
