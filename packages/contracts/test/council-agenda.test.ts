// SPDX-License-Identifier: Apache-2.0
import { expect,it } from 'vitest';
import { councilAgendaPages, CouncilAgendaPages, COUNCIL_AGENDA_MAX_PAGES } from '../src/work.js';
it('pages escaped maximum operational content without truncation and refuses oversized future inputs',()=>{
 const agenda={goals:Array.from({length:100},(_,i)=>({id:'goal-'+i,outcome:'\u0001'.repeat(4000),measure:'\u0001'.repeat(2000)})),progress:Array.from({length:100},()=>({note:'\u0001'.repeat(4000)})),asks:Array.from({length:50},()=>({reason:'\u0001'.repeat(2000)})),recentDecisions:Array.from({length:50},()=>({statement:'\u0001'.repeat(4000)}))};
 const pages=councilAgendaPages(agenda);expect(pages.length).toBeGreaterThan(400);expect(pages.length).toBeLessThan(COUNCIL_AGENDA_MAX_PAGES);expect(JSON.parse(pages.join(''))).toEqual(agenda);expect(CouncilAgendaPages.safeParse(Array.from({length:COUNCIL_AGENDA_MAX_PAGES+1},()=>'' )).success).toBe(false);
});
