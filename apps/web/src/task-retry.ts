// SPDX-License-Identifier: AGPL-3.0-only
/** Whether Tasks offers Retry: ended, not completed, no handed-off tasks, and not part of a work item (the item reruns its turns). */
export function canRetryTask(detail: {workItemId?: string | null; task: {active: boolean; state: string}; children: unknown[]}): boolean {
  return !detail.workItemId && !detail.task.active && detail.task.state !== 'completed' && !detail.children.length;
}
