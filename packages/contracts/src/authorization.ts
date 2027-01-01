// SPDX-License-Identifier: Apache-2.0
// C1 (v0.4.6): one table says for each kind of action whether it is automatic, asks the owner or is not allowed.
import { z } from '@hono/zod-openapi';

export const AuthorizationLevel = z.enum(['careful', 'balanced', 'hands_off']);
export const AuthorizationValue = z.enum(['automatic', 'ask', 'never']);
export const AuthorizationRow = z.enum(['own_work', 'run', 'accept', 'share', 'change_plan', 'architecture', 'dependency', 'spend', 'change_goal', 'release', 'publish', 'delete']);
export type AuthorizationLevel = z.infer<typeof AuthorizationLevel>;
export type AuthorizationValue = z.infer<typeof AuthorizationValue>;
export type AuthorizationRow = z.infer<typeof AuthorizationRow>;

export const LEVEL_LABELS: Record<AuthorizationLevel, string> = {careful: 'Careful', balanced: 'Balanced', hands_off: 'Hands-off'};
export const VALUE_LABELS: Record<AuthorizationValue, string> = {automatic: 'Automatic', ask: 'Ask me', never: 'Not allowed'};
const [A, M, N] = ['automatic', 'ask', 'never'] as const;
type Enforced = 'synauta' | 'asks' | 'told';
type RowInfo = {label: string; levels: Record<AuthorizationLevel, AuthorizationValue>; /** Who makes it hold: Synauta itself, the agent's program by asking first, or nobody but the agent, whose report is checked. */ enforced: Enforced; note?: string; automatic?: string};
const row = (label: string, [careful, balanced, hands_off]: readonly [AuthorizationValue, AuthorizationValue, AuthorizationValue], enforced: Enforced, more: Pick<RowInfo, 'note' | 'automatic'> = {}): RowInfo =>
  ({label, levels: {careful, balanced, hands_off}, enforced, ...more});
export const AUTHORIZATION_ROWS: Record<AuthorizationRow, RowInfo> = {
  own_work: row('Work in one’s own branch or copy, and submit it for review', [A, A, A], 'told', {note: 'When an item plans first, Synauta starts the work on the maker’s plan by this row. Synauta can check only the steps that an agent’s program asks about. Claude Code asks before each command, file read and file change; ordinary files, allowed tests and simple reading and local git commands in the item’s copy then run without a question. Codex does not ask before it changes files or runs commands in its own sandbox, or reads any file, also outside the copy; its own automatic review decides about the rest. Hermes asks only before file changes and a few risky commands, unless its own settings make it ask more. For other programs Synauta does not know.'}),
  run: row('Retry, replace an agent, extend an item within the plan’s total', [A, A, A], 'synauta'),
  accept: row('Accept work that its reviewers approved', [M, A, A], 'synauta'),
  share: row('Add accepted work to a shared version that is not final, such as an integration branch or a shared draft', [M, A, A], 'told', {note: 'Synauta decides when it starts.'}),
  change_plan: row('Change the plan without changing the goal', [M, A, A], 'synauta', {automatic: 'Automatic after review', note: 'What your goal page promises always asks you.'}),
  architecture: row('Architecture and important data structures', [M, M, A], 'told', {automatic: 'Automatic after review, and tell me'}),
  dependency: row('Add a free dependency or external service', [M, M, A], 'told'),
  spend: row('Spend money or exceed the plan’s total', [M, M, M], 'told', {note: 'Synauta enforces the plan’s total.'}),
  change_goal: row('Change the goal, features or user experience', [M, M, M], 'synauta', {note: 'This always asks.'}),
  release: row('Change the final version, release or deploy', [M, M, M], 'asks'),
  publish: row('Send messages to other people or publish', [M, M, M], 'asks'),
  delete: row('Delete data or change permissions', [N, M, M], 'asks'),
};
/** The values the owner may choose: a changed goal always asks, a release is automatic only as a named exception, and what only Synauta does is automatic or asks. */
export function rowChoices(key: AuthorizationRow): readonly AuthorizationValue[] {
  if (key === 'change_goal') return ['ask'];
  if (key === 'release') return ['ask', 'never'];
  return ['run', 'accept', 'share', 'change_plan'].includes(key) ? ['automatic', 'ask'] : AuthorizationValue.options;
}

/** A room's level and the rows that the owner changed. */
export const RoomAuthorization = z.strictObject({
  level: AuthorizationLevel.default('balanced'),
  rows: z.partialRecord(AuthorizationRow, AuthorizationValue).default({}),
}).refine(v => Object.entries(v.rows).every(([key, value]) => rowChoices(key as AuthorizationRow).includes(value!)), 'This value is not available for this action');
export type RoomAuthorization = z.infer<typeof RoomAuthorization>;
export const authorizationValue = (settings: RoomAuthorization, key: AuthorizationRow): AuthorizationValue =>
  settings.rows[key] ?? AUTHORIZATION_ROWS[key].levels[settings.level];

/** The rows for which the owner can name an exception. Synauta makes those of `own_work` and `accept` itself. */
export const ExceptionRow = AuthorizationRow.extract(['share', 'architecture', 'dependency', 'spend', 'release', 'publish', 'delete']);
export type ExceptionRow = z.infer<typeof ExceptionRow>;
const plain = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\p{Cc}]+$/u);
/** The connector recognizes this exact subset of repository commands. */
export const ProjectCommand = z.string().regex(/^(?:(?:pnpm|npm|yarn) (?:test|run (?:test|build))|(?:pnpm|yarn) build)$/);
export const commandTarget = (binding: string, command: string) =>
  `command:${binding}:${command}`;
export const ExceptionCreate = z.strictObject({
  row: ExceptionRow, target: plain(300),
  /** The version of a release. Without it the target is a test environment: deployments to try work, never a release. */
  version: plain(100).optional(),
}).refine(v => !v.version || v.row === 'release', 'Only a release names a version').or(z.strictObject({
  row:z.literal('own_work'), binding:z.uuid(), target:ProjectCommand,
  itemId:z.uuid().optional(),
}));
export const ExceptionView = z.strictObject({
  id: z.uuid(), row: AuthorizationRow, /** In words. */ target: z.string(), version: z.string().nullable(), itemId: z.uuid().nullable(), itemCode: z.string().nullable().default(null),
  /** For a repository command: the repository it was allowed for. */
  bindingId: z.uuid().nullable().default(null), repository: z.string().nullable().default(null),
  allowedBy: z.string(), createdAt: z.iso.datetime(),
}).openapi('AuthorizationException');
export type ExceptionView = z.infer<typeof ExceptionView>;

/** Exact targets, as one text with their kind in front. */
export const planTarget = (id: string) => `plan:${id}`;
/** Only the plans that makers write for the items of one work plan: no step of an agent. */
export const approachTarget = (id: string) => `approach:${id}`;
export const repositoryTarget = (repository: string, branch: string) => `repository:${repository}:${branch}`;
export const destinationTarget = (name: string) => `destination:${name}`;
export const exceptionTarget = (input: z.infer<typeof ExceptionCreate>) => {
  if (input.row==='own_work') return commandTarget(input.binding,input.target);
  const {row:key,target,version}=input;
  return key === 'share' ? repositoryTarget(target, 'next') : key === 'release' ? version ? destinationTarget(target) : `test:${target}` : `named:${target}`;
}
/** A finish that is a release, named exactly: `Release 1.2.0 to example.com`. Any other wording asks the owner. */
export function releaseOf(instruction: string | null | undefined) {
  const found = /^(?:release|deploy) (\S{1,100}) to ([^\n]{1,300}?)\.?$/i.exec((instruction ?? '').trim());
  return found ? {version: found[1]!, destination: found[2]!} : null;
}
