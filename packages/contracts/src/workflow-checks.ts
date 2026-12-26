// SPDX-License-Identifier: Apache-2.0
// Whether a check runs only for pull requests (check-applicability), worked out from the workflow files of the commit it
// is about. The connector reads those files itself; what an agent says about a check is no part of it. Everything this
// cannot tell for certain is a problem, so the check goes on blocking.
import { parseDocument } from 'yaml';
import type { z } from 'zod';
import type { CheckApplicability } from './dispatch.js';
import { checkNameKey } from './rooms.js';

/** The one system whose configuration is understood so far. */
export const GITHUB_ACTIONS = 'GitHub Actions';
/** The events that a push to an integration branch never causes. */
export const PULL_REQUEST_EVENTS = ['pull_request', 'pull_request_target'] as const;
type PullRequestEvent = typeof PULL_REQUEST_EVENTS[number];
const isPullRequest = (e: string): e is PullRequestEvent => (PULL_REQUEST_EVENTS as readonly string[]).includes(e);
/** A workflow file as Git holds it at one commit: its path, object id and text. */
export type WorkflowFile = {path: string; blob: string; text: string};

const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** The names a job's check can have: expressions stand for any text, and a matrix adds its values in brackets. */
export function jobHasCheck(job: string, name: string, options: {matrix?: boolean; workflow?: string} = {}): boolean {
  const {matrix = true, workflow} = options;
  const own = checkNameKey(job).split(/(\$\{\{.*?\}\})/).map(part => part.startsWith('${{') ? '.+' : escaped(part)).join('');
  const before = workflow === undefined ? '(?:.+ / )?' : `(?:${escaped(checkNameKey(workflow))} / )?`;
  return new RegExp(`^${before}${own}${matrix ? '(?: \\(.+\\))?' : ''}$`).test(checkNameKey(name));
}
/**
 * The pull request events a job's `if` limits it to, or null when it may run for others. Understood are comparisons of
 * github.event_name with a pull request event, alone or with further conditions (&&), in every alternative (||).
 */
function limitedTo(condition: unknown): PullRequestEvent[] | null {
  if (typeof condition !== 'string') return null;
  const text = condition.trim().replace(/^\$\{\{([\s\S]*)\}\}$/, '$1');
  if (/[()]|\$\{\{/.test(text)) return null;
  const events = text.split('||').map(way => way.split('&&').map(part => /^\s*github\.event_name\s*==\s*'([a-z_]+)'\s*$/.exec(part)?.[1]).find(e => e !== undefined && isPullRequest(e)));
  return events.every((e): e is PullRequestEvent => e !== undefined && isPullRequest(e)) ? [...new Set(events)] : null;
}
const record = (v: unknown): Record<string, unknown> | null => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null;
function eventsOf(on: unknown): string[] {
  if (typeof on === 'string') return [on];
  if (Array.isArray(on)) return on.map(String);
  return Object.keys(record(on) ?? {});
}

/** The job that is the check, when exactly one is and it runs only for pull requests; otherwise why that is not shown. */
export function pullRequestJob(files: readonly WorkflowFile[], name: string): {applicability: z.infer<typeof CheckApplicability>} | {problem: string} {
  const found: {file: WorkflowFile; job: string; events: string[]; limit: PullRequestEvent[] | null; calls: boolean}[] = [];
  for (const file of files) {
    const document = parseDocument(file.text);
    let content: Record<string, unknown> | null = null;
    try { content = document.errors.length ? null : record(document.toJS({maxAliasCount: 100})); } catch { /* Reported below. */ }
    // Any workflow could hold the check, so one that cannot be read leaves it open.
    if (!content) return {problem: `${file.path} could not be read as a workflow`};
    const workflow = typeof content.name === 'string' ? content.name : file.path;
    for (const [id, value] of Object.entries(record(content.jobs) ?? {})) {
      const job = record(value);
      if (!job) continue;
      const shown = typeof job.name === 'string' ? job.name : id, calls = job.uses !== undefined;
      if (!jobHasCheck(shown, name, {workflow, matrix: record(job.strategy)?.matrix !== undefined}) && !(calls && jobHasCheck(`${shown} / \${{ called }}`, name, {workflow}))) continue;
      found.push({file, job: shown, events: eventsOf(content.on), limit: limitedTo(job.if), calls});
    }
  }
  const one = found[0];
  if (!one) return {problem: 'no workflow at that commit has a job with this name'};
  if (found.length > 1) return {problem: `several jobs can have this name: ${found.slice(0, 4).map(f => `${f.job} in ${f.file.path}`).join(', ')}`};
  if (one.calls) return {problem: `${one.job} in ${one.file.path} calls another workflow, which is not followed`};
  const events = one.limit ? one.events.filter(e => (one.limit as string[]).includes(e)) : one.events;
  if (!events.length || !events.every(isPullRequest)) return {problem: `${one.job} in ${one.file.path} is not limited to pull requests (it runs for ${events.join(', ') || 'no known event'})`};
  return {applicability: {workflow: one.file.path, blob: one.file.blob, job: one.job, runsFor: events.filter(isPullRequest)}};
}
