// SPDX-License-Identifier: AGPL-3.0-only
import {execFileSync} from 'node:child_process';
import {lstat, mkdir, readFile, rename, unlink, writeFile} from 'node:fs/promises';
import {join} from 'node:path';

function exited(record: string) {
  const {pid, startedAt} = JSON.parse(record);
  if (!Number.isSafeInteger(pid) || pid < 1 || typeof startedAt !== 'string') return false;
  const time = Date.parse(startedAt);
  if (!Number.isFinite(time)) return false;
  try { process.kill(pid, 0); }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'ESRCH'; }

  // A reused PID can be live, including after a reboot. Inspect only its start time.
  // Allow for whole-second timestamps. If the OS cannot tell us, keep the lock.
  const start = pid === process.pid ? Date.now() - process.uptime() * 1000 :
    Date.parse(execFileSync('/bin/ps', ['-p', String(pid), '-o', 'lstart='], {
      encoding:'utf8', env:{LC_ALL:'C',TZ:'UTC'}, timeout:2000, stdio:['ignore','pipe','ignore'],
    }).trim() + ' UTC');
  return start > time + 1000;
}

export async function lockState(root: string) {
  const path = join(root,'acp.lock'), owner = join(path,'process.json');
  const record = JSON.stringify({pid:process.pid,startedAt:new Date().toISOString()});
  try {
    await mkdir(path,{mode:0o700});
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    const locked = new Error('ACP state is locked. Check for an active connection before removing a stale acp.lock directory.');
    try {
      if (!(await lstat(path)).isDirectory() || !(await lstat(owner)).isFile()) throw locked;
      const previous = await readFile(owner,'utf8');
      if (!exited(previous)) throw locked;
      // Only one contender can stage a replacement. Recheck after gaining that
      // exclusive slot, then publish the new owner without an unlocked interval.
      const next = join(path,'restart.json');
      await writeFile(next,record,{flag:'wx',mode:0o600});
      try {
        if (await readFile(owner,'utf8') !== previous) throw locked;
        await rename(next,owner);
      } catch (failure) {
        await unlink(next).catch(()=>{});
        throw failure;
      }
      return path;
    } catch { throw locked; }
  }
  await writeFile(owner,record,{flag:'wx',mode:0o600});
  return path;
}
