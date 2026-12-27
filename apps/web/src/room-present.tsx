// SPDX-License-Identifier: AGPL-3.0-only
import type { Approval, GovernanceDecision, Message, WorkItem, WorkPlan } from '@synauta/contracts';
import { itemWaits, planProgress, type RoomWorkList, type WorkTarget } from './room-work.js';
import { DecisionLinks, itemState, planNeeds, STATE } from './work.js';
import { navigate } from './work-navigation.js';
import { Code } from './work-code.js';

const live = (item: WorkItem) => !['accepted','failed','stopped'].includes(item.state);
export function activityFor(items: WorkItem[], participant: string) {
  return items.filter(item => live(item) && item.pending?.kind !== 'with_lead' &&
    (item.currentParticipantId ?? (itemWaits(item) ? item.lastParticipantId ?? item.briefing?.participantId : null)) === participant);
}

export function ActivityLink({item, open}: {item: WorkItem; open: (target: WorkTarget) => void}) {
  return <button className="present-link" onClick={() => open({kind:'item', id:item.id})}>
    {item.pending?.kind === 'with_lead' ? 'With the lead' : itemWaits(item) ? 'Needs you' : itemState(item)} · <Code code={item.code}/>{item.title}
    {item.stage && <small>Turn · {item.stage} · round {item.round}</small>}
  </button>;
}

export function RoomPresent({items, plans, waiting, actions, decisions, open}: {
  items: WorkItem[]; plans: WorkPlan[]; waiting: RoomWorkList['waiting']; actions: Approval[];
  decisions: GovernanceDecision[]; open: (target: WorkTarget) => void;
}) {
  const current = plans.filter(p => !['completed','stopped'].includes(p.state));
  const standalone = items.filter(i => live(i) && !i.planId && !['plan','lead'].includes(i.playbook));
  const approvals = new Set(items.filter(i => itemWaits(i)).map(i => i.approvalId));
  const other = actions.filter(a => !approvals.has(a.id));
  if (!(current.length || standalone.length || waiting.length || other.length || decisions.length)) return null;
  return <div className="room-present">
    {!!(waiting.length || other.length || decisions.length) && <><h3>Needs you</h3>
      <DecisionLinks waiting={waiting} open={open}/>
      {other.map(a => <div key={a.id}>{a.summary} <button onClick={() => navigate('#approval='+a.id)}>Review action</button></div>)}
      {decisions.map(d => <div key={d.id}>{d.statement} <button onClick={() => navigate('#decision='+d.id)}>Open decision</button></div>)}
    </>}
    {current.map(plan => {
      const progress = planProgress(plan);
      return <section key={plan.id}>
        <button className="present-link" onClick={() => open({kind:'plan', id:plan.id})}>
          <strong>Plan · <Code code={plan.code}/>{plan.title}</strong>
          <small>{planNeeds(plan)} · {progress.accepted} of {progress.total} selected work items accepted
            {progress.nextMilestone && ' · next milestone '+progress.nextMilestone.code}</small>
        </button>
        {items.filter(i => i.planId === plan.id && live(i)).map(i => <ActivityLink key={i.id} item={i} open={open}/>)}
      </section>;
    })}
    {!!standalone.length && <section><h3>Standalone work items</h3>
      {standalone.map(i => <ActivityLink key={i.id} item={i} open={open}/>)}
    </section>}
  </div>;
}

/** The historical message never authorizes an action. Show the linked object's status now. */
export function AnnouncementAction({message, items, plans}: {message: Message; items: WorkItem[]; plans: WorkPlan[]}) {
  const target = message.destination;
  if (message.authorKind !== 'system' || !target) return null;
  if (target.kind === 'approval') return <button onClick={() => navigate('#approval='+target.id)}>Review action</button>;
  const item = target.kind === 'item' && items.find(i => i.id === target.id);
  const plan = target.kind === 'plan' && plans.find(p => p.id === target.id);
  const status = item ? item.pending?.kind === 'with_lead' ? 'With the lead' : itemWaits(item) ? 'Needs you' : STATE[item.state]
    : plan ? (plan.decision ? 'Needs you · ' : '') + planNeeds(plan) : null;
  return <div className="announcement-action">{status && <small>Now · {status}</small>}
    <button onClick={() => navigate(`#room=${message.roomId}&${target.kind}=${target.id}`)}>{item && item.playbook === 'plan' ? 'Open planning turn' : item && item.playbook === 'lead' ? 'Open lead turn' : target.kind === 'item' ? 'Open work item' : 'Open plan'}</button>
  </div>;
}
