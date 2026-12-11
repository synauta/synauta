// SPDX-License-Identifier: AGPL-3.0-only
import {afterEach,expect,it,vi} from 'vitest';
import {startTaskScheduler} from '../../src/task-scheduler.js';
import type {RoomStore} from '../../src/store.js';

afterEach(()=>{vi.useRealTimers();vi.restoreAllMocks();});
it('never overlaps maintenance passes and drains an in-flight pass before stopping',async()=>{
  vi.useFakeTimers();let release:()=>void=()=>{};
  const tick=vi.fn(()=>new Promise<void>(resolve=>{release=resolve;}));
  const recoverExpired=vi.fn(async()=>0),scheduler=startTaskScheduler({recoverExpired,skipOffline:async()=>0,tasks:{tick}} as unknown as RoomStore);
  await vi.advanceTimersByTimeAsync(4000);expect(tick).toHaveBeenCalledTimes(1);expect(recoverExpired).toHaveBeenCalledTimes(1);
  let stopped=false;const stopping=scheduler.stop().then(()=>{stopped=true;});await Promise.resolve();expect(stopped).toBe(false);release();await stopping;
  await vi.advanceTimersByTimeAsync(5000);expect(tick).toHaveBeenCalledTimes(1);
});
it('fails readiness on maintenance failure without logging task data and recovers on a successful pass',async()=>{
  vi.useFakeTimers();const log=vi.spyOn(console,'error').mockImplementation(()=>{});
  const tick=vi.fn().mockRejectedValueOnce(new Error('PRIVATE_TASK_CONTENT')).mockResolvedValue(undefined);
  const scheduler=startTaskScheduler({recoverExpired:async()=>0,skipOffline:async()=>0,tasks:{tick}} as unknown as RoomStore);
  await vi.advanceTimersByTimeAsync(0);expect(scheduler.ready()).toBe(false);expect(log).toHaveBeenCalledWith('Room task maintenance unavailable');
  await vi.advanceTimersByTimeAsync(1000);expect(scheduler.ready()).toBe(true);await scheduler.stop();
});
