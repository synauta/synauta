// SPDX-License-Identifier: Apache-2.0
// The language briefings for the owner are written in (P6). Browser-safe: no schema imports.
// Code, commits, documentation and agent-to-agent handoffs keep the project's language.

/** A BCP 47 language tag, for example `en`, `zh-CN` or `pt-BR`. */
export const BRIEFING_LANGUAGE_PATTERN = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}$/;
export const DEFAULT_BRIEFING_LANGUAGE = 'en';

/** Languages offered in room settings. Any other valid tag can be entered. */
export const BRIEFING_LANGUAGES: readonly {tag: string; name: string}[] = [
  {tag: 'en', name: 'English'},
  {tag: 'zh-CN', name: '简体中文 (Chinese, Simplified)'},
  {tag: 'zh-TW', name: '繁體中文 (Chinese, Traditional)'},
  {tag: 'ja', name: '日本語 (Japanese)'},
  {tag: 'ko', name: '한국어 (Korean)'},
  {tag: 'de', name: 'Deutsch (German)'},
  {tag: 'fr', name: 'Français (French)'},
  {tag: 'es', name: 'Español (Spanish)'},
  {tag: 'pt-BR', name: 'Português (Portuguese, Brazil)'},
  {tag: 'it', name: 'Italiano (Italian)'},
  {tag: 'nl', name: 'Nederlands (Dutch)'},
  {tag: 'ru', name: 'Русский (Russian)'},
];

/** The English name of a language tag, for prompts: "Chinese (China)" for `zh-CN`. Falls back to the tag. */
export function briefingLanguageName(tag: string): string {
  try { return new Intl.DisplayNames(['en'], {type: 'language'}).of(tag) ?? tag; }
  catch { return tag; }
}

/**
 * Which built-in text Synauta has for a briefing language: Simplified Chinese for zh, zh-CN,
 * zh-SG and zh-Hans; English for English and, as a fallback, for every other language.
 */
export function builtInBriefingLanguage(tag: string): {lang: 'en' | 'zh'; fallback: boolean} {
  const t = tag.toLowerCase();
  if (t === 'zh' || t === 'zh-cn' || t === 'zh-sg' || t.startsWith('zh-hans')) return {lang: 'zh', fallback: false};
  if (t === 'en' || t.startsWith('en-')) return {lang: 'en', fallback: false};
  return {lang: 'en', fallback: true};
}

/** The headings of a briefing's four parts, in the briefing language where Synauta has them. */
export function briefingHeadings(tag: string): {done: string; problems: string; decision: string; next: string} {
  return builtInBriefingLanguage(tag).lang === 'zh'
    ? {done: '做了什么', problems: '问题和未检查的内容', decision: '你需要决定什么', next: '接下来会怎样'}
    : {done: 'What was done', problems: 'Problems and what was not checked', decision: 'What you need to decide', next: 'What happens next'};
}

/** The language a stored briefing is actually written in: English when Synauta had no built-in text for the room's language. */
export function renderedBriefingLanguage(b: {language: string; fallback?: boolean}): string {
  return b.fallback ? 'en' : b.language;
}
