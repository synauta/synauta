// SPDX-License-Identifier: AGPL-3.0-only
// Standalone isolated-guest acceptance probe. Deliberately absent from the CLI.
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {Socket} from 'node:net';
import {claimGuest, localPolicy, operatorDiscard} from './policy.js';
import {chromium} from './chromium.js';
import {profile} from './profile.js';

async function probe() {
  const {binding, permitted} = localPolicy();
  claimGuest();
  const input = new Socket({fd: 3, readable: true, writable: false});
  const output = new Socket({fd: 4, readable: false, writable: true});
  const adapter = chromium(input, output, permitted, () => control.quarantine());
  const {agent, control} = profile(adapter, binding, permitted);
  const stop = () => {
    control.stop();
    input.destroy();
    output.destroy();
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  const monitor = setInterval(() => { if (!permitted()) stop(); }, 100);
  try {
    await control.initialize();
    const handle = agent.open(binding);
    if (await agent.run(handle, 'title') !== 'Synthetic') throw Error();
    await agent.run(handle, 'activate');
    const lease = await control.acquire(binding);
    await control.renew(lease);
    if (await agent.run(handle, 'title').then(() => true, () => false)) throw Error();
    control.stop();
    const request = randomUUID();
    console.info('Operator discard request', request);
    const deadline = performance.now() + 60000;
    while (!operatorDiscard(request)) {
      if (input.destroyed || output.destroyed || performance.now() >= deadline || !permitted()) throw Error();
      await delay(100);
    }
    if (input.destroyed || output.destroyed || performance.now() >= deadline) throw Error();
    await control.discard(lease);
    if (await agent.run(agent.open(binding), 'title') !== 'Synthetic') throw Error();
    console.info('Synthetic exclusion and discard passed');
  } finally {
    clearInterval(monitor);
    stop();
  }
}
probe().catch(() => {
  console.error('Browser probe denied');
  process.exitCode = 1;
});
