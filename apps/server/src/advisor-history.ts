// SPDX-License-Identifier: AGPL-3.0-only
import type { PoolClient } from 'pg';
import { assistant, who } from './assistant.js';

// Called inside the same transaction as the decision. A late reply loses its job ID.
export async function closeAdvice(c: PoolClient, id: unknown, action: string, note = '', ownerDecision = true) {
  await c.query(`UPDATE advisor_threads SET closed=true,job_id=NULL,
    events=events || jsonb_build_array(jsonb_build_object('type','decision','ownerDecision',$4::boolean,'at',$2::text,'participantId',NULL,'text',$3::text))
    WHERE decision_id=$1 AND NOT closed`, [id, new Date().toISOString(), (ownerDecision && assistant() ? `By ${who()}: ` : '') + (note ? action + ': ' + note : action), ownerDecision && !assistant()]);
}
/** What became of a decision after it was recorded. Called inside the transaction that changes it. */
export async function correctAdvice(c: PoolClient, id: unknown, text: string) {
  await c.query(`UPDATE advisor_threads SET events=events || jsonb_build_array(jsonb_build_object('type','decision','ownerDecision',false,'at',$2::text,'participantId',NULL,'text',$3::text))
    WHERE decision_id=$1`, [id, new Date().toISOString(), text]);
}
