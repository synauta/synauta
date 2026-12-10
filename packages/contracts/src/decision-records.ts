// SPDX-License-Identifier: Apache-2.0
import { z } from '@hono/zod-openapi';
import { DecisionView } from './governance-api.js';

export const DecisionRecord = z.strictObject({
  decision:DecisionView, reviews:z.array(DecisionView),
  export:z.strictObject({sha256:z.string(),createdAt:z.iso.datetime()}).nullable(),
});
export const DecisionExport = z.strictObject({filename:z.string(),markdown:z.string(),sha256:z.string()});
export type DecisionRecordView=z.infer<typeof DecisionRecord>;
export type DecisionExportView=z.infer<typeof DecisionExport>;
