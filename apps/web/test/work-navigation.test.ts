// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from 'vitest';
import { destination } from '../src/work-navigation.js';

it('restores exact room destinations without accepting action parameters', () => {
  const room = '11111111-1111-4111-8111-111111111111';
  const id = '22222222-2222-4222-8222-222222222222';
  for (const kind of ['plan','item','turn','task','schedule']) {
    expect(destination(`#room=${room}&${kind}=${id}`)).toEqual({room, kind, id});
  }
  for (const kind of ['approval','digest','decision','step','work']) {
    expect(destination(`#${kind}=${id}`)).toEqual({kind,id});
  }
  expect(destination('#access')).toEqual({kind:'access'});
  expect(destination('#room='+room)).toEqual({kind:'room',room});
  expect(destination('#room='+room+'&schedules')).toEqual({kind:'schedules',room});
  expect(destination('#room='+room+'&settings')).toEqual({kind:'settings',room});
  expect(destination('#approval='+id+'&action=approve')).toBeNull();
  expect(destination('#room='+room+'&message=12')).toEqual({room,kind:'message',id:'12'});
  expect(destination('#room='+room+'&message=12&action=stop')).toBeNull();
  expect(destination('#message-12')).toBeNull();
});
