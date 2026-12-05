// SPDX-License-Identifier: Apache-2.0
import { z } from '@hono/zod-openapi';
import { DecisionView } from './governance-api.js';

export const ProposalEvidence = z.strictObject({
  repository:z.string(),number:z.number().int().positive(),baseCommit:z.string(),headCommit:z.string(),
  state:z.enum(['open','closed','merged']),draft:z.boolean(),checkedAt:z.iso.datetime(),url:z.url(),
});
export const DecisionRecord = z.strictObject({
  decision:DecisionView, reviews:z.array(DecisionView),
  proposalCheck:z.strictObject({evidence:ProposalEvidence.nullable(),error:z.string().nullable()}).nullable(),
  export:z.strictObject({sha256:z.string(),createdAt:z.iso.datetime(),status:z.enum(['ready','sending','sent','failed']),lastError:z.string().nullable(),destination:z.string().nullable()}).nullable(),
  writerConfigured:z.boolean(),
  configuredDestination:z.string().nullable(),
});
export const DecisionExport = z.strictObject({filename:z.string(),markdown:z.string(),sha256:z.string()});
export type DecisionRecordView=z.infer<typeof DecisionRecord>;
export type DecisionExportView=z.infer<typeof DecisionExport>;
export type ProposalVerification=z.infer<typeof ProposalEvidence>;
