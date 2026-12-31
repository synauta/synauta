// SPDX-License-Identifier: AGPL-3.0-only
// v0.4.4: what an assistant may call. Every route of the API is listed with its decision; a route that is not listed
// is refused, and a test fails until it is. `some` marks routes whose handler decides more: see `needs` and
// `ownerOnly` in work-store.ts and work-plan-store.ts.
import type { Context } from 'hono';
import { matchedRoutes } from 'hono/route';
import type { Pool } from 'pg';
import { asAssistant, type Assistant } from './assistant.js';

export type Decision = 'allow' | 'some' | 'refuse';
const list = (decision: Decision, text: string) => text.trim().split('\n').map(line => [line.trim(), decision] as const);
export const ASSISTANT_ROUTES: ReadonlyMap<string, Decision> = new Map([
  ...list('allow', `
    GET /v1/status
    GET /v1/updates
    GET /v1/me
    GET /v1/openapi.json
    DELETE /v1/access-tokens/current
    GET /v1/rooms
    GET /v1/rooms/:id
    GET /v1/rooms/:id/participants
    GET /v1/rooms/:id/messages
    POST /v1/rooms/:id/messages
    GET /v1/rooms/:id/runs
    GET /v1/rooms/:id/chains
    POST /v1/rooms/:id/chains/:chain/stop
    GET /v1/rooms/:id/work-status
    GET /v1/rooms/:id/events
    GET /v1/rooms/:id/export
    GET /v1/rooms/:id/attachments
    POST /v1/rooms/:id/attachments
    GET /v1/rooms/:id/tasks
    GET /v1/rooms/:id/tasks/:item
    GET /v1/rooms/:id/schedules
    GET /v1/rooms/:id/schedules/:item/history
    GET /v1/rooms/:id/work
    GET /v1/rooms/:id/plans
    GET /v1/attachments/:id
    DELETE /v1/attachments/:id
    GET /v1/runs/:id
    POST /v1/runs/:id/stop
    GET /v1/step-approvals
    GET /v1/governance/waiting
    GET /v1/work
    GET /v1/work/:id
    GET /v1/codes/:code
    POST /v1/work/:id/stop
    POST /v1/work/:id/notes
    POST /v1/work/:id/guidance
    GET /v1/plans/waiting
    GET /v1/plans/:id
    GET /v1/plans/:id/history
    POST /v1/plans/:id/revise`),
  ...list('some', `
    POST /v1/rooms
    GET /v1/room-options
    GET /v1/integrations/contitext/projects
    POST /v1/rooms/:id/contitext/save
    POST /v1/rooms/:id/work
    POST /v1/rooms/:id/plans
    POST /v1/work/:id/decision
    POST /v1/work/:id/control
    POST /v1/work/:id/reassign
    PATCH /v1/plans/:id
    POST /v1/plans/:id/items
    PATCH /v1/plans/:id/items/:itemId
    DELETE /v1/plans/:id/items/:itemId
    POST /v1/plans/:id/items/:itemId/rerun
    POST /v1/plans/:id/start
    POST /v1/plans/:id/control
    POST /v1/plans/:id/answer`),
  ...list('refuse', `
    GET /v1/inbox
    GET /v1/templates
    POST /v1/templates
    GET /v1/templates/:id
    PATCH /v1/templates/:id
    GET /v1/templates/:id/versions
    POST /v1/templates/:id/archive
    POST /v1/templates/:id/copy
    GET /v1/templates/:id/export
    POST /v1/templates/import
    GET /v1/rooms/:id/template-update
    POST /v1/rooms/:id/template-update
    PATCH /v1/rooms/:id
    POST /v1/rooms/:id/authorization-exceptions
    DELETE /v1/rooms/:id/authorization-exceptions/:exception
    POST /v1/rooms/:id/participants
    PATCH /v1/rooms/:id/participants/:participant
    GET /v1/chains/paused
    POST /v1/rooms/:id/chains/:chain/continue
    POST /v1/rooms/:id/schedule-preview
    POST /v1/rooms/:id/tasks
    POST /v1/rooms/:id/tasks/:item/actions
    POST /v1/rooms/:id/schedules
    PUT /v1/rooms/:id/schedules/:item
    POST /v1/rooms/:id/schedules/:item/actions
    POST /v1/rooms/:id/advisor
    GET /v1/rooms/:id/contitext
    GET /v1/rooms/:id/contitext/recording
    POST /v1/work/:id/sign-in-link
    PUT /v1/work/:id/checks-not-required
    POST /v1/work/:id/extend
    POST /v1/work/:id/extend-turn
    POST /v1/plans/:id/extend
    POST /v1/runs/:id/retry
    GET /v1/runs/:id/holds
    POST /v1/runs/:id/resolve-hold
    POST /v1/step-approvals/:id/decide
    GET /v1/storage
    GET /v1/models
    POST /v1/models
    PATCH /v1/models/:id
    GET /v1/repository-bindings
    POST /v1/repository-bindings
    PATCH /v1/repository-bindings/:id
    GET /v1/connector
    GET /v1/runners
    POST /v1/runners
    PATCH /v1/runners/:id
    DELETE /v1/runners/:id
    PATCH /v1/runners/:id/capacity
    POST /v1/runners/:id/rotate
    POST /v1/runners/:id/revoke
    GET /v1/device-requests/:id
    POST /v1/device-requests/:id/open
    POST /v1/device-requests/:id/renew
    POST /v1/device-requests/:id/approve
    POST /v1/device-requests/:id/reject
    GET /v1/login-requests/:id
    POST /v1/login-requests/:id/approve
    POST /v1/login-requests/:id/reject
    GET /v1/access-tokens
    POST /v1/access-tokens
    PATCH /v1/access-tokens/:id
    DELETE /v1/access-tokens/:id
    GET /v1/integrations/contitext
    DELETE /v1/integrations/contitext
    POST /v1/integrations/contitext/link
    GET /v1/integrations/contitext/readers
    PUT /v1/integrations/contitext/default
    GET /v1/governance
    PUT /v1/governance
    GET /v1/governance/digests
    GET /v1/governance/digests/:id
    GET /v1/governance/notifications
    PUT /v1/governance/notifications
    GET /v1/governance/notifications/deliveries
    GET /v1/governance/approvals
    GET /v1/governance/approvals/:id
    POST /v1/governance/approvals/:id/actions
    GET /v1/governance/decisions
    GET /v1/governance/decisions/:id
    POST /v1/governance/decisions/:id/export
    POST /v1/governance/decisions/:id/actions
    POST /v1/governance/decisions/:id/resolve-question
    GET /v1/governance/progress
    POST /v1/governance/progress
    GET /v1/council/budget
    GET /v1/council/schedule
    PUT /v1/council/schedule
    POST /v1/council/sessions
    POST /v1/runners/register
    POST /v1/runners/reply-checks
    POST /v1/runners/advisor/claim
    POST /v1/runners/advisor/status
    POST /v1/runners/advisor/reply
    POST /v1/runners/agent-requests
    POST /v1/runners/agent-requests/poll
    POST /v1/runners/:id/heartbeat
    POST /v1/runs/claim
    POST /v1/runs/:id/events
    POST /v1/runs/:id/complete
    POST /v1/runs/:id/files
    POST /v1/runs/:id/settle
    POST /v1/runs/:id/consume-approval
    POST /v1/runs/:id/step-approvals
    POST /v1/runs/:id/step-approvals/:approval
    GET /v1/runs/:id/attachments/:file`),
]);

/** What a path's id names: where its room is found, and the answer when there is no such thing. */
const TARGETS: Record<string, {sql: string; code: string}> = {
  rooms: {sql: 'SELECT id AS room_id FROM rooms WHERE id=$1', code: 'room_not_found'},
  plans: {sql: 'SELECT room_id FROM work_plans WHERE id=$1', code: 'work_plan_not_found'},
  work: {sql: 'SELECT room_id FROM work_items WHERE id=$1', code: 'work_item_not_found'},
  runs: {sql: 'SELECT room_id FROM runs WHERE id=$1', code: 'run_not_found'},
  // A file that was not sent yet is only its uploader's.
  attachments: {sql: "SELECT room_id FROM attachments WHERE id=$1 AND (message_id IS NOT NULL OR direction='out' OR assistant->>'id'=$2)", code: 'attachment_not_found'},
};
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * Runs one request of an assistant: the route's decision, then the room of what the path names, then the handler as
 * this assistant. Something in another room gets the same answer as something that does not exist.
 */
export async function assistantRequest(c: Context, next: () => Promise<void>, by: Assistant, pool: Pool) {
  const route = matchedRoutes(c).find(r => r.method !== 'ALL');
  if (!route || (ASSISTANT_ROUTES.get(`${route.method} ${route.path}`) ?? 'refuse') === 'refuse')
    return c.json({error: 'assistant_not_allowed', message: 'An assistant may not do this. Only the owner can, in Synauta.'}, 403);
  const [, , kind = '', param] = route.path.split('/'), target = TARGETS[kind];
  if (param === ':id') {
    // Read here as written: an id in another notation would be checked as one thing and handled as another.
    const id = c.req.path.split('/')[3] ?? '';
    if (!target || !UUID.test(id)) return c.json({error: 'invalid_request'}, 400);
    const row = (await pool.query<{room_id: string}>(target.sql, kind === 'attachments' ? [id, by.id] : [id])).rows[0];
    if (!row || !by.rooms.includes(row.room_id)) return c.json({error: target.code}, 404);
  }
  await asAssistant(by, next);
  if (c.res.headers.get('content-type')?.startsWith('application/json')) {
    const text = JSON.stringify(forAssistant(await c.res.json(), by.mcp));
    c.res = new Response(text, {status: c.res.status, headers: c.res.headers});
  }
  return undefined;
}

/** Reasons for waiting that tell of work in other rooms. */
const ELSEWHERE = new Set(['waiting_for_fair_turn', 'waiting_for_connector', 'waiting_for_repository']);
/**
 * A view without what an assistant must not learn: that other rooms keep an agent busy, the details of a step an agent
 * asks permission for, and the code and page of a sign-in, which are the owner's to use.
 */
export function forAssistant(value: unknown, hideSignIn = false): unknown {
  if (Array.isArray(value)) return value.map(v => forAssistant(v, hideSignIn));
  if (!value || typeof value !== 'object') return value;
  if ('signIn' in value && value.signIn && typeof value.signIn === 'object' && 'flow' in value.signIn && (hideSignIn || value.signIn.flow === 'link')) {
    if ('pending' in value) return forAssistant({...value, signIn: null, decision: null, briefing: null, pending: {kind: 'sign_in', detail: 'Sign-in pending.'}}, hideSignIn);
    return null; // A historical turn may have no public result.
  }
  return Object.fromEntries(Object.entries(value).flatMap(([key, v]): [string, unknown][] => {
    if (['waitReason', 'reason', 'errorCode'].includes(key) && ELSEWHERE.has(v as string)) return [[key, 'waiting_for_agent']];
    if (key === 'stepApprovals' && Array.isArray(v)) return [[key, v.map(withoutStep)]];
    if ((key === 'missedSteps' || key === 'stepRequests') && Array.isArray(v)) return [[key, v.map(withoutStep)]];
    if (key === 'signIn' && v && typeof v === 'object') {
      // The card has both fields always; an agent's result has them only when it sent them.
      const shown = Object.entries(v).filter(([k]) => k !== 'url' && k !== 'code');
      return [[key, {...Object.fromEntries(shown), ...'requestId' in v ? {url: null, code: null} : {}}]];
    }
    return [[key, forAssistant(v, hideSignIn)]];
  }));
}
/** A step approval, open or missed, as an assistant sees it: that an agent waits for the owner, not what it asks. */
export const withoutStep = <T extends object>(step: T) => ({...step, ...'facts' in step ? {facts: undefined, row: undefined} : {}, title: 'An agent asks the owner for permission.', detail: '', ...'options' in step ? {options: []} : {}});
