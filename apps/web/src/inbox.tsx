// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useState } from 'react';
import { api } from './api.js';
import { ApprovalInbox } from './approval-inbox.js';
import { DecisionInbox } from './governance.js';
import { StepApprovalList } from './step-approvals.js';

/** Everything waiting for the owner, in one place. */
export function InboxPanel({approvalId, close, openRoom}: {approvalId: string | null; close: () => void; openRoom: (id: string) => void}) {
  return <section className="governance-page" aria-label="Inbox">
    <header className="governance-header"><div><div className="eyebrow">YOUR WORKSPACE</div><h1>Inbox</h1></div><button onClick={close}>Back to rooms</button></header>
    <p>What your agents are waiting on you for: steps to approve, actions to authorize and Council decisions.</p>
    <StepApprovalList openRoom={openRoom}/>
    <ApprovalInbox selectedId={approvalId} openRoom={openRoom}/>
    <DecisionInbox openRoom={openRoom}/>
  </section>;
}

/** How many things wait for the owner, refreshed in the background. */
export function useInboxCount(enabled: boolean) {
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const read = async () => {
      const [steps, actions, decisions] = await Promise.all([
        api<unknown[]>('/v1/step-approvals').catch(() => []),
        api<{items: unknown[]}>('/v1/governance/approvals?history=false').then(page => page.items, () => []),
        api<{items: {status: string}[]}>('/v1/governance/decisions').then(page => page.items.filter(item => item.status === 'pending'), () => []),
      ]);
      if (alive) setCount(steps.length + actions.length + decisions.length);
    };
    void read(); const timer = setInterval(() => void read(), 15000);
    return () => { alive = false; clearInterval(timer); };
  }, [enabled]);
  return count;
}
