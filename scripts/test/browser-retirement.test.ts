// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import {afterEach,expect,it,vi} from 'vitest';
import {retireBrowserFeatures} from '../../apps/web/src/retire-browser-features.js';
afterEach(()=>vi.unstubAllGlobals());
it('unregisters old Synauta workers despite push failures and only removes Synauta caches',async()=>{
  const unregister=vi.fn().mockResolvedValue(true);
  const unrelated=vi.fn();
  vi.stubGlobal('location',{origin:'https://rooms.example.invalid'});
  vi.stubGlobal('navigator',{serviceWorker:{getRegistrations:async()=>[
    {active:{scriptURL:'https://rooms.example.invalid/sw.js'},pushManager:{getSubscription:async()=>{throw new Error('Unavailable');}},unregister},
    {active:{scriptURL:'https://rooms.example.invalid/other/sw.js'},unregister:unrelated}
  ]}});
  const remove=vi.fn().mockRejectedValueOnce(new Error('Storage failure')).mockResolvedValue(true);
  const cache={keys:async()=>['synauta-first','unrelated-cache','synauta-second'],delete:remove};
  vi.stubGlobal('caches',cache);vi.stubGlobal('window',{caches:cache});
  await retireBrowserFeatures();
  expect(unregister).toHaveBeenCalledOnce();expect(unrelated).not.toHaveBeenCalled();
  expect(remove.mock.calls).toEqual([['synauta-first'],['synauta-second']]);
});
