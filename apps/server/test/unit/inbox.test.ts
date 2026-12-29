// SPDX-License-Identifier: AGPL-3.0-only
import {expect,it,vi} from 'vitest';
import {pendingPages} from '../../src/inbox.js';

it('reads all pending pages once and deduplicates a moving page boundary',async()=>{
  const read = vi.fn()
    .mockResolvedValueOnce({items:[{id:'a'},{id:'b'}],nextCursor:'b'})
    .mockResolvedValueOnce({items:[{id:'b'},{id:'c'}],nextCursor:null});
  const actions = await pendingPages<{id:string}>(read);
  expect(read).toHaveBeenLastCalledWith('b');
  expect(actions.map(a => a.id)).toEqual(['a','b','c']);
});
