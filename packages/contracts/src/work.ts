// SPDX-License-Identifier: Apache-2.0
import { z } from '@hono/zod-openapi';
import { EntityId, Handle } from './rooms.js';
import { TaskRequest } from './tasks.js';

export const WorkFeature = z.enum(['task-handoff', 'work-status', 'artifacts']);
export const WorkFeatures = z.array(WorkFeature).max(3).refine(v => new Set(v).size === v.length, 'Duplicate feature');
export const HandoffRequest = TaskRequest.omit({participantId: true}).extend({requestId: EntityId, target: Handle});
export const WorkTask = z.strictObject({id: EntityId, rootId: EntityId, parentId: EntityId.nullable(), title: z.string(), depth: z.number().int().min(0).max(4)});
export type Handoff = z.infer<typeof HandoffRequest>;
export type Feature = z.infer<typeof WorkFeature>;
