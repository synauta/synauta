// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from 'vitest';
import { firstWorkVisit, nextWorkVisit, workPageKey } from '../src/work-navigation.js';

it('opens a fresh Work page on every visit so the sidebar always returns to the list', () => {
  // Sidebar Work: the list.
  const list = nextWorkVisit(firstWorkVisit);
  expect(list.id).toBeNull();
  // Selecting an item inside the page does not change the visit; Work again must remount.
  const again = nextWorkVisit(list);
  expect(again.id).toBeNull();
  expect(workPageKey(again)).not.toBe(workPageKey(list));
  // Inbox Open on a later row opens that item; a second Open of another row opens that one.
  const second = nextWorkVisit(again, 'item-2');
  const third = nextWorkVisit(second, 'item-3');
  expect([second.id, third.id]).toEqual(['item-2', 'item-3']);
  expect(new Set([list, again, second, third].map(workPageKey)).size).toBe(4);
  // Opening the same item twice is still a new visit (back at its detail, not a stale view).
  expect(workPageKey(nextWorkVisit(third, 'item-3'))).not.toBe(workPageKey(third));
  // After an item, the sidebar's Work goes back to the list.
  expect(nextWorkVisit(third).id).toBeNull();
});

import { destination } from '../src/work-navigation.js';

it('restores exact room destinations without accepting action parameters', () => {
  const room = '11111111-1111-4111-8111-111111111111';
  const id = '22222222-2222-4222-8222-222222222222';
  for (const kind of ['plan','item','turn','task','schedule']) {
    expect(destination(`#room=${room}&${kind}=${id}`)).toEqual({room, kind, id});
  }
  for (const kind of ['approval','digest','decision','work']) {
    expect(destination(`#${kind}=${id}`)).toEqual({kind,id});
  }
  expect(destination('#room='+room)).toEqual({kind:'room',room});
  expect(destination('#room='+room+'&schedules')).toEqual({kind:'schedules',room});
  expect(destination('#room='+room+'&settings')).toEqual({kind:'settings',room});
  expect(destination('#approval='+id+'&action=approve')).toBeNull();
  expect(destination('#room='+room+'&message=12')).toEqual({room,kind:'message',id:'12'});
  expect(destination('#room='+room+'&message=12&action=stop')).toBeNull();
  expect(destination('#message-12')).toBeNull();
});
