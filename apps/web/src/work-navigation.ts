// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Each request to show the Work page is a new visit: the sidebar's Work opens the list, an
 * Inbox Open opens that item. The page is keyed by the visit, so clicking Work again while
 * an item's detail is open returns to the list instead of keeping the old selection.
 */
export interface WorkVisit { id: string | null; visit: number }
export const firstWorkVisit: WorkVisit = {id: null, visit: 0};
export const nextWorkVisit = (current: WorkVisit, id: string | null = null): WorkVisit => ({id, visit: current.visit + 1});
export const workPageKey = ({id, visit}: WorkVisit) => `${visit}:${id ?? 'all'}`;
