// SPDX-License-Identifier: AGPL-3.0-only
// P5: how the owner pays for each agent, and cost as Synauta knows it. Only metered agents count against
// cost limits; the others are limited by time and turns.
import { useState } from 'react';
import type { Model, WorkItem } from '@synauta/contracts';

type Billing = Model['billing'];
type Usage = WorkItem['used'];

export const BILLING: Record<Billing, string> = {
  subscription: 'Subscription',
  metered: 'Metered API',
  own_hardware: 'Own hardware',
  unknown: 'Not set',
};
const BILLING_NOTE: Record<Billing, string> = {
  subscription: 'A flat plan: no cost limits apply; time and turn limits do.',
  metered: 'Paid per use: cost is shown and room or plan cost limits apply when you set them.',
  own_hardware: 'Runs on your computer: no cost limits apply; time and turn limits do.',
  unknown: 'Choose how you pay for this agent. Until then no cost limits apply to it.',
};

export function billingLabel(model: Pick<Model, 'billing' | 'estimatedHourlyUsd'> | undefined) {
  if (!model) return '';
  return model.billing === 'metered' && model.estimatedHourlyUsd != null ? `${BILLING.metered}, about $${model.estimatedHourlyUsd}/h` : BILLING[model.billing];
}

/** The owner's choice of billing mode for one agent, and its hourly estimate when metered. */
export function BillingField({model, save}: {model: Model; save: (patch: {billing: Billing; estimatedHourlyUsd?: number | null}) => Promise<void>}) {
  const [hourly, setHourly] = useState(model.estimatedHourlyUsd == null ? '' : String(model.estimatedHourlyUsd));
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const run = async (patch: {billing: Billing; estimatedHourlyUsd?: number | null}) => {
    setBusy(true); setError('');
    try { await save(patch); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };
  return <div className="agent-billing">
    <label>Paid for by<select value={model.billing} disabled={busy} onChange={e => void run({billing: e.target.value as Billing})}>
      {(Object.keys(BILLING) as Billing[]).map(b => <option key={b} value={b}>{BILLING[b]}</option>)}
    </select></label>
    {model.billing === 'metered' && <form onSubmit={e => { e.preventDefault(); void run({billing: 'metered', estimatedHourlyUsd: hourly.trim() ? Number(hourly) : null}); }}>
      <label>Estimated USD per hour of work<input type="number" min={0} max={10000} step="any" value={hourly} placeholder="Only if it reports no cost" onChange={e => setHourly(e.target.value)}/></label>
      <button disabled={busy}>Save</button>
    </form>}
    <small className="small-note">{BILLING_NOTE[model.billing]}</small>
    {error && <small className="error" role="alert">{error}</small>}
  </div>;
}

/** Cost for the owner: reported and estimated, and how many runs have no known cost. Empty when nothing is known. */
export function costText(used: Pick<Usage, 'costUsd' | 'estimatedUsd' | 'unpricedRuns'>) {
  const parts: string[] = [];
  if (used.costUsd > 0) parts.push(`$${used.costUsd.toFixed(2)}${used.estimatedUsd > 0 ? (used.estimatedUsd >= used.costUsd - 1e-9 ? ' estimated' : ` (incl. $${used.estimatedUsd.toFixed(2)} estimated)`) : ''}`);
  if (used.unpricedRuns > 0) parts.push(`${used.unpricedRuns} run${used.unpricedRuns === 1 ? '' : 's'} without a known cost`);
  return parts.join(', ');
}
