// SPDX-License-Identifier: Apache-2.0
import { z } from '@hono/zod-openapi';
import { approvalDisplay } from './step-approvals.js';
import { publicText } from './public-text.js';
import { EntityId, Handle } from './rooms.js';
import { TaskRequest } from './tasks.js';
import { ApprovalContinuation } from './approvals.js';
import { WorkTurnContext } from './dispatch.js';
import { GuidanceView, RunningTurnView, TurnActivity } from './turns.js';

// `standing-grants` is announced by 0.4.5 connectors only; the server sends them none.
export const WorkFeature = z.enum(['task-handoff', 'work-status', 'artifacts', 'execution-timing', 'concurrent-execution', 'admission-readiness', 'governance-decisions','action-approvals','contitext-project','step-approvals','dispatch','room-rules','owner-briefing','work-planning','criteria-status','plan-lead','long-turns','browser-tools','failure-reports','external-checks','standing-grants','reviewed-plans','release-restore','room-checks','check-gates','finish-integration','finish-recovery','tool-sign-in','work-failures','sign-in-on-open','advisor','check-applicability','program-checks','step-clock','contitext-recording','ready-answers','step-rules','plan-changes']);
// Servers before 0.4.1 take at most 16 features; against them the connector drops the newest until they fit.
export const WorkFeatures = z.array(WorkFeature).max(WorkFeature.options.length).refine(v => new Set(v).size === v.length, 'Duplicate feature');
export const HandoffRequest = TaskRequest.omit({participantId: true}).extend({requestId: EntityId, target: Handle});
export const COUNCIL_AGENDA_PAGE_CHARS=16000;
export const COUNCIL_AGENDA_MAX_PAGES=1024;
export const CouncilAgendaPages=z.array(z.string().max(COUNCIL_AGENDA_PAGE_CHARS)).max(COUNCIL_AGENDA_MAX_PAGES);
export function councilAgendaPages(agenda:unknown){return CouncilAgendaPages.parse(JSON.stringify(agenda).match(/[\s\S]{1,16000}/g)??[]);}
export const WorkTask = z.strictObject({id: EntityId, rootId: EntityId, parentId: EntityId.nullable(), title: z.string(), depth: z.number().int().min(0).max(4), governance:z.strictObject({sessionId:EntityId,revisionId:EntityId,agendaPages:CouncilAgendaPages.optional()}).optional(),approval:ApprovalContinuation.optional(),work:WorkTurnContext.optional()});
export type Handoff = z.infer<typeof HandoffRequest>;
export type Feature = z.infer<typeof WorkFeature>;

export const WorkReport = z.strictObject({state:z.enum(['working','blocked','awaiting_permission']),summary:z.string().trim().min(1).max(300)});
export const WorkStatusView = z.strictObject({runId:EntityId,participantId:EntityId,taskId:EntityId.nullable(),supported:z.boolean(),active:z.boolean(),report:WorkReport.extend({receivedAt:z.iso.datetime(),stale:z.boolean()}).nullable(),
  upgradeConnector:z.string().optional(),
  /** The work item this run is a turn of, if any (P3). */
  workItemId:EntityId.nullable().default(null),
  /** While the run is active: when its time runs out, and whether its connector takes a new deadline and guidance (P3). */
  turn:RunningTurnView.nullable().default(null),
  /** The agent's steps and tool use during the run, without private reasoning (P6). */
  activity:TurnActivity.nullable().default(null),
  /** The owner's guidance to the run (P6). */
  guidance:z.array(GuidanceView).max(20).default([])});
export type WorkReportInput = z.infer<typeof WorkReport>;
export type WorkStatus = z.infer<typeof WorkStatusView>;
// Defense in depth for public progress summaries, not a general secret detector.
export function publicWorkSummary(value:string):string {
  return publicText(approvalDisplay(value, '').title,300) || 'Progress updated.';
}

export const ArtifactRequest = z.strictObject({requestId:EntityId,filename:z.string().trim().min(1).max(255).refine(v=>!/[\\/]/.test(v)&&v!=='.'&&v!=='..'&&![...v].some(c=>c.charCodeAt(0)<32||c.charCodeAt(0)===127),'Use a filename, not a path').transform(v=>v.normalize('NFC')),encoding:z.enum(['utf8','base64']),content:z.string().max(28*1024*1024)});
