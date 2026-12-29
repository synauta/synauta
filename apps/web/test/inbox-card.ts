// SPDX-License-Identifier: AGPL-3.0-only
// One wait as the Inbox shows it: the only card for it, with the room it belongs to.
import { createElement as h } from 'react';
import type { WorkItem, WorkPlan } from '@synauta/contracts';
import { NeedsYou } from '../src/needs-you.js';
import { ownerWaits, type InboxData } from '../src/waits.js';

export const noWaits: InboxData = {items: [], plans: [], actions: [], steps: [], decisions: [], limits: []};
const noop = () => {};
export const inboxCards = (data: Partial<InboxData>, room = 'Example room') => {
  const all = {...noWaits, ...data}, waits = ownerWaits(all);
  return h(NeedsYou, {waits, plans: all.plans, rooms: new Map(waits.map(w => [w.roomId, room])), reloadSteps: noop, links: {openItem: noop, openPlan: noop, openRoom: noop}});
};
export const itemCard = (item: WorkItem, plans: WorkPlan[] = [], room?: string) => inboxCards({items: [item], plans}, room);
export const planCard = (plan: WorkPlan) => inboxCards({plans: [plan]});
