// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from 'vitest';
import { canRetryTask } from '../src/task-retry.js';

const ended = {task: {active: false, state: 'reply_received'}, children: []};
it('offers Retry for an ended ordinary task, never for a work item turn or its handed-off tasks', () => {
  expect(canRetryTask(ended)).toBe(true);
  expect(canRetryTask({...ended, workItemId: null})).toBe(true);
  expect(canRetryTask({...ended, workItemId: '7f0c3c2e-6f43-4a53-8b1e-2f0f4c7b9a10'})).toBe(false);
  expect(canRetryTask({...ended, task: {active: true, state: 'running'}})).toBe(false);
  expect(canRetryTask({...ended, task: {active: false, state: 'completed'}})).toBe(false);
  expect(canRetryTask({...ended, children: [{}]})).toBe(false);
});
