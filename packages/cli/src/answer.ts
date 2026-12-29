// SPDX-License-Identifier: AGPL-3.0-only
// v0.4.4: the answers of inbox, plan, watch and work: short JSON with the next commands and a link, and errors that
// say what to do, each kind with its own exit code. Documented in docs/command-line.md.
import { commandName } from '@synauta/runner';

export const EXIT = {ok: 0, failed: 1, usage: 2, timeLimit: 3, signIn: 4, notAllowed: 5, notFound: 6, conflict: 7, unreachable: 8} as const;
export type ExitCode = typeof EXIT[keyof typeof EXIT];
export class CliError extends Error {
  constructor(message: string, readonly exit: ExitCode = EXIT.failed, readonly code = 'failed', readonly details: {permission?: string; link?: string; next?: string[]; choices?: {id: string; name: string}[]} = {}) { super(message); }
}
export const usage = (message: string) => new CliError(message, EXIT.usage, 'usage');

/** No answer is longer than this many characters, its last line break included. `--full` on a show command gives everything. */
export const ANSWER_MAX = 24000;
const CAPS = [2000, 800, 400, 200, 100, 60];
/** Never shortened: a cut command, link or id would be wrong rather than short, and what an answer sends is read before it is chosen. */
const WHOLE = new Set(['id', 'command', 'read', 'link', 'next', 'seen', 'permission', 'error', 'result', 'url', 'commit', 'sends']);
const EXTRAS = new Set(['leadsTo', 'briefing', 'choices', 'recommendation', 'byDefault', 'blockedBy', 'origin']);
export const short = (text: string, max: number) => text.length <= max ? text : `${text.slice(0, max).trimEnd()}…${max > 60 ? ` [${text.length - max} more characters]` : ''}`;
function capped(value: unknown, max: number): unknown {
  if (typeof value === 'string') return short(value, max);
  if (Array.isArray(value)) return value.map(v => capped(v, max));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, WHOLE.has(k) ? v : capped(v, max)]));
}
/** The answer as printed: long texts are shortened, more so the more there are. */
export function printed(answer: unknown): string {
  for (const max of CAPS) { const text = JSON.stringify(capped(answer, max), null, 2); if (text.length < ANSWER_MAX) return text; }
  // Rarely needed: without the explanations, which the page and the show commands have.
  const compact = (value: unknown) => JSON.stringify(capped(value, CAPS.at(-1)!), (k, v: unknown) => EXTRAS.has(k) ? undefined : v), text = compact(answer);
  if (text.length < ANSWER_MAX || !answer || typeof answer !== 'object') return text;
  // What may not be shortened is still too long: leave out whole entries of the longest list, and say how many.
  const rest = {...answer} as Record<string, unknown>, size = (k: string) => JSON.stringify(rest[k]).length;
  for (let leftOut = 1; ; leftOut++) {
    const longest = Object.keys(rest).filter(k => k !== 'next' && Array.isArray(rest[k]) && (rest[k] as unknown[]).length).sort((a, b) => size(b) - size(a))[0];
    if (!longest) return compact({link: rest.link, next: rest.next, leftOut: 'everything: open the link'});
    rest[longest] = (rest[longest] as unknown[]).slice(0, -1);
    const less = compact({...rest, leftOut});
    if (less.length < ANSWER_MAX) return less;
  }
}
/** The first entries that fit in so many characters: at least one, each whole. */
export function fitting<T>(list: readonly T[], max: number): T[] {
  let used = 0;
  return list.filter((entry, i) => (used += JSON.stringify(entry).length) <= max || i === 0);
}

/** How much of the texts that answers send goes on one page: they are never shortened. */
const SENDS_MAX = 8000;
/** Pages of at most so many waits each, fewer when their answers are long. A wait is never split. */
export function waitPages<T extends {exits: readonly {sends?: string}[]}>(waits: readonly T[], size: number): T[][] {
  const pages: T[][] = []; let used = 0;
  for (const wait of waits) {
    const sends = wait.exits.reduce((sum, e) => sum + (e.sends ? JSON.stringify(e.sends).length : 0), 0), page = pages.at(-1);
    if (page && page.length < size && used + sends <= SENDS_MAX) { page.push(wait); used += sends; } else { pages.push([wait]); used = sends; }
  }
  return pages;
}

/** One shell word. Placeholders such as TEXT stay as they are. */
const word = (value: string) => /^[A-Za-z0-9_@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;
/** Builds commands to run next. They keep --assistant, so a follow-up never uses the owner's access instead. */
export const commands = (assistant: boolean) => (...parts: (string | number)[]) => [commandName(), ...parts.map(p => word(String(p))), ...assistant ? ['--assistant'] : []].join(' ');
export type Command = ReturnType<typeof commands>;

/** Pages of the web app. */
export const pages = (origin: string) => ({
  inbox: `${origin}/#inbox`,
  rooms: `${origin}/#rooms`,
  access: `${origin}/#access`,
  room: (room: string) => `${origin}/#room=${room}`,
  settings: (room: string) => `${origin}/#room=${room}&settings`,
  message: (room: string, seq: number) => `${origin}/#room=${room}&message=${seq}`,
  roomWork: (room: string) => `${origin}/#room=${room}&work`,
  plan: (room: string, id: string) => `${origin}/#room=${room}&plan=${id}`,
  item: (id: string, room?: string) => room ? `${origin}/#room=${room}&item=${id}` : `${origin}/#work=${id}`,
  action: (id: string) => `${origin}/#approval=${id}`,
  step: (id: string) => `${origin}/#step=${id}`,
  decision: (id: string) => `${origin}/#decision=${id}`,
});
export type Pages = ReturnType<typeof pages>;

/** What to do about an error of the server, in plain words. */
const ADVICE: Record<string, string> = {
  room_not_found: 'There is no such room, or this sign-in may not use it. List the rooms with: synauta room list',
  work_plan_not_found: 'There is no such plan, or this sign-in may not use its room.',
  work_item_not_found: 'There is no such work item, or this sign-in may not use its room.',
  code_not_found: 'Nothing has this code, or this sign-in may not use its room.',
  room_code_taken: 'Another of your rooms has or had this code. Choose another one.',
  work_plan_item_not_found: 'The plan has no such item any more. Look at its items again.',
  work_decision_not_allowed: 'This choice is not possible now. Look at the item again and use one of the commands it lists.',
  decision_closed_or_changed: 'This was decided or changed in the meantime. Nothing was done; look at it again before you decide.',
  ready_answer_not_found: 'The question has no answer with this number. Nothing was sent; look at it again.',
  work_not_active: 'The work item has ended, so nothing was changed.',
  turn_not_running: 'No turn is running now. To leave text for the next turn, use: synauta work note --item ID --text TEXT',
  connector_upgrade_required: 'The agent\'s connector is too old for this. Its owner can run synauta upgrade on its computer.',
  work_connector_update_required: 'The agent\'s connector is too old for this role. Its owner can run synauta upgrade on its computer.',
  work_role_unavailable: 'That participant cannot take this role: it is off or is not an agent. Choose another one.',
  work_role_conflict: 'One agent cannot have both roles. Choose another one.',
  work_allowance_used_up: 'The item has no execution time left. The owner can extend its limits.',
  work_plan_allowance_used_up: 'The plan has used up its allowance. The owner can extend it.',
  work_needs_collaborative_room: 'Work items need a collaborative room. The owner can change the mode: synauta room mode --room ID --mode collaborative',
  room_not_active: 'The room is archived or closed. Use another room.',
  work_checks_blocking: 'Required checks block this item. Send it back to fix them, or the owner accepts with --waive-checks --text WHY.',
  work_checks_changed: 'The blocking checks changed in the meantime. Nothing was done; look at the item again.',
  work_finish_required: 'The accepted work has not been integrated yet, so accepting cannot complete the item.',
  work_plan_stopped: 'The plan was stopped and cannot go on. Create a new plan.',
  work_plan_not_running: 'The plan is not running, so it cannot be paused.',
  work_plan_not_paused: 'The plan is not paused, so there is nothing to resume.',
  work_plan_not_complete: 'The plan can be accepted once every selected item is completed.',
  work_plan_no_question: 'The plan has no open question.',
  work_plan_question_changed: 'The plan asks another question now. Nothing was sent; look at it again.',
  work_plan_no_planner: 'The plan has no planner to ask. Change its items yourself.',
  work_plan_planning_active: 'The planner is still working. Wait for its proposal.',
  work_plan_full: 'The plan has the most items it can have (40).',
  work_plan_item_started: 'The item has started, so it cannot be changed. Give guidance or a note on its work item instead.',
  work_plan_item_ended: 'The item has ended, so this cannot be changed.',
  work_plan_item_not_ended: 'Only an item that was stopped or failed can run again.',
  work_plan_dependency_invalid: 'An item can only wait for other items of the same plan.',
  sign_in_ended: 'The sign-in request has ended. Look at the item again.',
  sign_in_superseded: 'The agent sent a newer sign-in request. Look at the item again.',
  sign_in_expired: 'The sign-in request expired. Ask for a new one.',
  sign_in_not_started: 'The sign-in has not been opened yet. Open it first.',
  already_decided: 'This was already decided.',
  approval_expired: 'The request expired before it was decided.',
  step_approval_closed: 'The request ended before the answer arrived, so the agent did not use it.',
  governance_revision_changed: 'The room rules changed since this was asked. Reject it, or have the agent ask again.',
  recording_disabled: 'Recording to a project is off in this room, so nothing was saved. The owner can turn it on in the room\'s settings.',
  contitext_project_changed: 'The room has another project now, so nothing was saved. Look at the room again.',
  contitext_not_linked: 'No Contitext account is linked. The owner can link one under Contitext in the account menu. A room works without a project.',
  contitext_relink_required: 'Contitext no longer accepts the link. The owner can connect it again under Contitext in the account menu.',
  contitext_unavailable: 'Contitext could not be reached. Try again, or leave out the project.',
  message_not_found: 'The room has no such message.',
  template_not_found: 'There is no such template. List them with: synauta template list',
  template_archived: 'The template was archived. List the others with: synauta template list',
  repository_binding_not_found: 'There is no such repository. List them with: synauta room options',
  model_not_found: 'The agent is no longer available. List the others with: synauta room options',
  integration_retired: 'This agent\'s connection is no longer supported, so it cannot join a room.',
  participant_limit: 'The room has the most agents it can have (16), counting those turned off.',
  invalid_request: 'The server did not accept these values. Check the options with --help.',
  unauthorized: 'The server does not accept this sign-in. Run synauta login URL, or check the owner key.',
  internal_error: 'The server had a problem. Look at the current state, then try again.',
  rate_limited: 'Too many requests. Wait a minute and try again.',
};
const plain = (value: unknown) => typeof value === 'string' ? value.replace(/\p{C}+/gu, ' ').trim().slice(0, 600) : '';
/** An error answer of the server as an error of the command. */
export function serverError(status: number, payload: unknown): CliError {
  const body = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {};
  const code = typeof body.error === 'string' && /^[a-z_]+$/.test(body.error) ? body.error : 'request_failed';
  const said = plain(body.message) || [ADVICE[code] ?? `The server refused this: ${code} (HTTP ${status}).`, plain(body.problem)].filter(Boolean).join(' ');
  const exit = status === 401 ? EXIT.signIn : status === 403 ? EXIT.notAllowed : status === 404 ? EXIT.notFound : status === 409 ? EXIT.conflict : status === 400 ? EXIT.usage
    : status === 408 || status === 429 || status >= 500 ? EXIT.unreachable : EXIT.failed;
  return new CliError(said, exit, code, typeof body.permission === 'string' ? {permission: plain(body.permission)} : {});
}
/** The error answer. */
export const errorAnswer = (e: CliError) => printed({error: e.code, message: e.message, ...e.details});
