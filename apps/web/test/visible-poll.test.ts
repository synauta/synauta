// SPDX-License-Identifier: AGPL-3.0-only
import {expect, it, vi} from 'vitest';
import {pollVisible} from '../src/visible-poll.js';

it('reads twelve times a minute, drops background ticks and refreshes on return',async()=>{
  vi.useFakeTimers();
  const page = Object.assign(new EventTarget(), {visibilityState:'visible'});
  vi.stubGlobal('document',page);
  const read = vi.fn(async()=>{});
  const stop = pollVisible(read);
  try {
    await vi.advanceTimersByTimeAsync(59999);
    expect(read).toHaveBeenCalledTimes(12);
    page.visibilityState='hidden';
    page.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(60000);
    expect(read).toHaveBeenCalledTimes(12);
    page.visibilityState='visible';
    page.dispatchEvent(new Event('visibilitychange'));
    expect(read).toHaveBeenCalledTimes(13);
  } finally { stop(); vi.useRealTimers(); vi.unstubAllGlobals(); }
});
