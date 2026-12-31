// SPDX-License-Identifier: AGPL-3.0-only
import type { Message, WorkItem, WorkPlan } from '@synauta/contracts';
import { itemWaits, type WorkTarget } from './room-work.js';
import { itemState, planNeeds, STATE } from './work.js';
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
