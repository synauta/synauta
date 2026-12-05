// SPDX-License-Identifier: Apache-2.0
import { z } from '@hono/zod-openapi';
import { EntityId } from './rooms.js';
import { DecisionSubmission } from './governance-api.js';

export type ActionJson=null|boolean|number|string|ActionJson[]|{[key:string]:ActionJson};
/** A bounded JSON value, without coercion or executable/interpolated fields. */
function validJson(value:unknown,depth=0,budget={nodes:2048}):value is ActionJson {
  if(depth>8||--budget.nodes<0)return false;
  if(value===null||typeof value==='boolean')return true;
  if(typeof value==='number')return Number.isFinite(value);
  if(typeof value==='string')return value.length<=8000;
  if(Array.isArray(value))return value.length<=64&&Array.from(value).every(item=>validJson(item,depth+1,budget));
  if(typeof value!=='object'||!value)return false;
  if(Object.getPrototypeOf(value)!==Object.prototype&&Object.getPrototypeOf(value)!==null)return false;
  const keys=Object.keys(value);
  return keys.length<=64&&keys.every(key=>key.length<=100&&!['__proto__','constructor','prototype'].includes(key)&&validJson((value as Record<string,unknown>)[key],depth+1,budget));
}
export function canonicalActionJson(value:ActionJson):string {
  if(value===null||typeof value!=='object')return JSON.stringify(value);
  if(Array.isArray(value))return '['+value.map(canonicalActionJson).join(',')+']';
  return '{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonicalActionJson(value[key]!)).join(',')+'}';
}
export const ActionPayload=z.strictObject({
  operation:z.string().regex(/^[a-z][a-z0-9_.-]{0,79}$/),
  parameters:z.unknown().refine(value=>validJson(value),'Use bounded JSON parameters').transform(value=>value as ActionJson),
}).refine(value=>!validJson(value.parameters)||new TextEncoder().encode(canonicalActionJson(value)).length<=16384,'Action exceeds 16 KiB');
export const ActionApprovalRequest=z.strictObject({
  requestId:EntityId,
  decision:DecisionSubmission.omit({proposal:true,reviewOf:true,answersAsk:true,progress:true}),
  action:ActionPayload,
  urgency:z.enum(['normal','urgent']).default('normal'),
  expiresInSeconds:z.number().int().min(60).max(86400).default(86400),
  continuation:z.string().trim().min(1).max(4000),
});
export const ApprovalStatus=z.enum(['pending','approved','rejected','expired','withdrawn']);
export const ApprovalView=z.strictObject({
  id:EntityId,roomId:EntityId,taskId:EntityId,rootTaskId:EntityId,requesterId:EntityId,sourceRunId:EntityId,revisionId:EntityId,
  requesterName:z.string(),summary:z.string(),rationale:z.string(),goal:z.string(),rule:z.string(),action:ActionPayload,payloadHash:z.string().regex(/^[a-f0-9]{64}$/),
  category:z.string(),estimatedCostUsd:z.number().nonnegative().nullable(),changesGovernance:z.boolean(),dissent:z.array(z.string()),
  urgency:z.enum(['normal','urgent']),status:ApprovalStatus,expiresAt:z.iso.datetime(),createdAt:z.iso.datetime(),
  decidedAt:z.iso.datetime().nullable(),reason:z.string().nullable(),consumedAt:z.iso.datetime().nullable(),
  resumedAt:z.iso.datetime().nullable(),continuationRunId:EntityId.nullable(),
});
export const ApprovalPage=z.strictObject({items:z.array(ApprovalView),nextCursor:EntityId.nullable()});
export const ApprovalDecision=z.strictObject({action:z.enum(['approve','reject']),reason:z.string().trim().max(2000).default('')});
export const ApprovalConsumption=z.strictObject({approvalId:EntityId,payloadHash:z.string().regex(/^[a-f0-9]{64}$/)});
export const ApprovalContinuation=z.strictObject({approvalId:EntityId,status:ApprovalStatus,payloadHash:z.string(),action:ActionPayload,expiresAt:z.iso.datetime(),reason:z.string().nullable(),instructions:z.string()});
export type Approval=z.infer<typeof ApprovalView>;
export type ApprovalRequest=z.infer<typeof ActionApprovalRequest>;
export function canonicalApprovalJson(request:ApprovalRequest) {
  return canonicalActionJson({...request,decision:{...request.decision,proposedLevel:request.decision.proposedLevel??null}});
}
