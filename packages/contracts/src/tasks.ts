// SPDX-License-Identifier: Apache-2.0
import { z } from '@hono/zod-openapi';
import { EntityId, MessageView, RunView } from './rooms.js';
import { GovernanceId } from './governance.js';

const ids = z.array(EntityId).max(8).default([]).refine(v => new Set(v).size === v.length, 'Duplicate reference');
export const TaskRequest = z.strictObject({
  title: z.string().trim().min(1).max(200), instructions: z.string().trim().min(1).max(6000),
  expectedResult: z.string().trim().max(2000).default(''), participantId: EntityId,
  // participantId remains the first recipient for existing clients and stored schedules.
  participantIds: z.array(EntityId).min(1).max(16).refine(v => new Set(v).size === v.length, 'Duplicate participant').optional(),
  messageIds: ids, attachmentIds: ids,
});
const zone = z.string().min(1).max(100);
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const CalendarRule = z.discriminatedUnion('kind', [
  z.strictObject({kind: z.literal('once'), timezone: zone, localDateTime: z.string().regex(/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/), offsetChoice: z.enum(['reject', 'earlier', 'later']).default('reject')}),
  z.strictObject({kind: z.literal('daily'), timezone: zone, time}),
  z.strictObject({kind: z.literal('weekly'), timezone: zone, time, weekdays: z.array(z.number().int().min(1).max(7)).min(1).max(7).refine(v => new Set(v).size === v.length, 'Duplicate weekday')}),
]);
export const ScheduleDefinition = z.strictObject({request: TaskRequest, calendar: CalendarRule, unavailable: z.enum(['wait', 'skip']).default('wait')});
export const TaskState = z.enum(['waiting','running','awaiting_approval','reply_received','needs_attention','completed','cancelled','missed','skipped']);
export const TaskView = TaskRequest.extend({
  parentTaskId: EntityId.nullable(), rootTaskId: EntityId, depth: z.number().int().min(0).max(4),
  id: EntityId, roomId: EntityId, scheduleId: EntityId.nullable(), revision: z.number().int().nullable(),
  upgradeConnector: z.string().optional(),
  state: TaskState, reason: z.string().nullable(), active: z.boolean(), dueAt: z.iso.datetime(), startBy: z.iso.datetime(),
  triggerMessageId: EntityId, createdAt: z.iso.datetime(), updatedAt: z.iso.datetime(),
}).openapi('Task');
export const TaskAttemptView = z.strictObject({id: EntityId, taskId: EntityId, chainId: EntityId, createdAt: z.iso.datetime(), dueAt: z.iso.datetime().nullable().optional(), startedAt: z.iso.datetime().nullable().optional(), startDelaySeconds: z.number().nonnegative().nullable().optional(), runs: z.array(RunView)});
export const TaskEventView = z.strictObject({id: EntityId, type: z.string(), detail: z.record(z.string(),z.unknown()), createdAt: z.iso.datetime()});
export const TaskDetail = z.strictObject({workItemId: EntityId.nullable().optional(), task: TaskView, children: z.array(TaskView).max(8), parent: TaskView.nullable(), attempts: z.array(TaskAttemptView), messages: z.array(MessageView), events: z.array(TaskEventView), nextEventCursor: EntityId.nullable(), nextRunCursor: EntityId.nullable()});
export const TaskPage = z.strictObject({items: z.array(TaskView), nextCursor: EntityId.nullable()});
export const CouncilScheduleBinding=z.strictObject({eligibleFrom:z.iso.datetime().optional(),revisionId:EntityId,agents:z.array(z.strictObject({role:GovernanceId,participantId:EntityId})).min(2).max(16)});
export const ScheduleView = z.strictObject({council:CouncilScheduleBinding.nullable().optional(),id: EntityId, roomId: EntityId, revision: z.number().int().positive(), definition: ScheduleDefinition, status: z.enum(['active','paused','archived','finished']), reason: z.string().nullable(), nextDueAt: z.iso.datetime().nullable(), createdAt: z.iso.datetime()}).openapi('Schedule');
export const SchedulePage = z.strictObject({items: z.array(ScheduleView), nextCursor: EntityId.nullable()});
export const ScheduleEventView = z.strictObject({id: EntityId, type: z.string(), dueAt: z.iso.datetime().nullable(), taskId: EntityId.nullable(), detail: z.record(z.string(),z.unknown()), createdAt: z.iso.datetime()});
export const ScheduleHistory = z.strictObject({items: z.array(ScheduleEventView), nextCursor: EntityId.nullable()});
export const SchedulePreview = z.strictObject({occurrences: z.array(z.strictObject({dueAt:z.iso.datetime(),localTime:z.string(),skipped:z.boolean()}))});
export const TaskCreate = z.strictObject({request: TaskRequest.optional(), scheduleId: EntityId.optional()}).refine(v => Boolean(v.request) !== Boolean(v.scheduleId), 'Choose a task request or schedule');
export const TaskAction = z.strictObject({action: z.enum(['complete','retry','cancel'])});
export const ScheduleAction = z.strictObject({action: z.enum(['pause','resume','archive'])});
export const PageQuery = z.object({cursor: EntityId.optional(),limit: z.coerce.number().int().min(1).max(50).default(25)});
export const TaskDetailQuery = PageQuery.extend({runCursor: EntityId.optional()});
export type TaskInput = z.infer<typeof TaskRequest>;
export function taskParticipantIds(request: Pick<TaskInput, 'participantId' | 'participantIds'>): string[] {
  return request.participantIds ?? [request.participantId];
}
export type Calendar = z.infer<typeof CalendarRule>;
export type ScheduleInput = z.infer<typeof ScheduleDefinition>;
export type Task = z.infer<typeof TaskView>;
export type Schedule = z.infer<typeof ScheduleView>;
