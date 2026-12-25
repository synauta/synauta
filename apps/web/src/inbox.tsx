// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useState } from 'react';
import { useDecisionRevision } from './decision-state.js';
import { api } from './api.js';
import { ApprovalInbox } from './approval-inbox.js';
import { DecisionInbox } from './governance.js';
import { StepApprovalList, usePendingSteps } from './step-approvals.js';
import type { Approval, GovernanceDecision, StepApproval, WorkItem, WorkPlan } from '@synauta/contracts';
import { pendingWork } from './room-work.js';
import { WorkInbox } from './work.js';

/** Everything waiting for the owner, in one place. */
export function InboxPanel({data, decisionId, approvalId, close, openRoom, openWork, openPlan}: {data: ReturnType<typeof useInbox>; decisionId: string | null; approvalId: string | null; close: () => void; openRoom: (id: string) => void; openWork: (id: string) => void; openPlan?: (roomId: string, planId: string) => void}) {
  return <section className="governance-page" aria-label="Inbox">
    <header className="governance-header"><div><div className="eyebrow">YOUR WORKSPACE</div><h1>Inbox</h1></div><button onClick={close}>Back to rooms</button></header>
    <p>What your agents are waiting on you for: work items, steps to approve, actions to authorize and Council decisions.</p>
    {data.error && <p role="alert">Some requests could not refresh. Showing the last available information.</p>}
    <WorkInbox items={data.items} plans={data.plans} openWork={openWork} openRoom={openRoom} {...openPlan ? {openPlan} : {}}/>
    <StepApprovalList items={data.steps} reload={data.reloadSteps} openRoom={openRoom}/>
    <ApprovalInbox pending={data.actions} selectedId={approvalId} openRoom={openRoom}/>
    <DecisionInbox selectedId={decisionId} pending={data.decisions} openRoom={openRoom}/>
  </section>;
}

export interface InboxData {
  items: WorkItem[]; plans: WorkPlan[]; actions: Approval[]; decisions: GovernanceDecision[]; steps: StepApproval[];
}

export function inboxCount(data: InboxData) {
  const {waitingItems, waitingPlans} = pendingWork(data.items, data.plans);
  return waitingItems.length + waitingPlans.length + data.steps.length + data.actions.length + data.decisions.length;
}

// Only pending requests are paged through, never the whole history.
export async function pendingPages<T extends {id: string}>(url: string, read = api) {
  const rows = new Map<string, T>();
  let cursor: string | null = null;
  do {
    const page: {items: T[]; nextCursor: string | null} = await read(url + (cursor ? '&cursor='+cursor : ''));
    for (const row of page.items) rows.set(row.id, row);
    cursor = page.nextCursor;
  } while (cursor);
  return [...rows.values()];
}

export function useInbox(enabled: boolean) {
  const revision = useDecisionRevision();
  const [steps, reloadSteps] = usePendingSteps(enabled);
  const [data, setData] = useState<Omit<InboxData,'steps'>>({items:[], plans:[], actions:[], decisions:[]});
  const [error, setError] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    let alive = true, busy = false;
    const read = async () => {
      if (busy) return;
      busy = true;
      const [items, plans, actions, decisions] = await Promise.allSettled([
        api<WorkItem[]>('/v1/work'), api<WorkPlan[]>('/v1/plans/waiting'),
        pendingPages<Approval>('/v1/governance/approvals?history=false'),
        pendingPages<GovernanceDecision>('/v1/governance/decisions?pending=true'),
      ]);
      busy = false;
      if (!alive) return;
      setError([items, plans, actions, decisions].some(r => r.status === 'rejected'));
      setData(old => ({
        items:items.status === 'fulfilled' ? items.value : old.items,
        plans:plans.status === 'fulfilled' ? plans.value : old.plans,
        actions:actions.status === 'fulfilled' ? actions.value.filter(a => Date.parse(a.expiresAt) > Date.now()) : old.actions,
        decisions:decisions.status === 'fulfilled' ? decisions.value : old.decisions,
      }));
    };
    void read(); const timer = setInterval(() => void read(), 15000);
    return () => { alive = false; clearInterval(timer); };
  }, [enabled, revision]);
  return {...data, steps, reloadSteps, error};
}
