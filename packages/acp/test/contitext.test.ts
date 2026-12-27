// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { TurnResult, type RemoteWork, type TurnResultInput } from '@synauta/contracts';
import { RoomTools } from '../src/room-tools.js';
import { contitextPrompt } from '../src/work-prompt.js';

const project = 'group/fair', handoff = 'The hall is booked.';
it('explains the exact project, optional access and who records the work', () => {
  expect(contitextPrompt(undefined, true)).toEqual([]);
  for (const value of [{recording:true}, {recording:false}, {}]) {
    const prompt = contitextPrompt({project, handoff, ...value}, true).join(' ');
    for (const phrase of [project, handoff, 'each Contitext call', 'read and search', 'cannot open', 'without failing, waiting or asking for installation'])
      expect(prompt).toContain(phrase);
    expect(prompt).not.toContain('project_use');
    if (value.recording) {
      expect(prompt).toContain('Synauta records the milestones');
      expect(prompt).toContain('Do not write a handoff or checkpoint');
      expect(prompt).toContain('at most one "suggestion"');
    } else {
      expect(prompt).not.toContain('"suggestion"');
      expect(prompt).toContain(value.recording === false ? 'recording is off' : 'does not record');
    }
  }
  expect(contitextPrompt({project, handoff, recording:true}, false).join(' ')).not.toContain('"suggestion"');
});

it('allows only a single bounded decision or question and keeps old servers compatible', async () => {
  const suggestion = {kind:'decision', text:'Keep both doors open.'};
  const result = {type:'ready_for_review', summary:'Done.', suggestion};
  for (const invalid of [[suggestion,suggestion], {...suggestion,kind:'handoff'}, {...suggestion,text:' '}, {...suggestion,text:'x'.repeat(1001)}])
    expect(TurnResult.safeParse({...result,suggestion:invalid}).success).toBe(false);
  const tools = new RoomTools();
  await tools.start();
  try {
    for (const recording of [true, false, undefined]) {
      const turnId = randomUUID();
      const work = {lease:{runId:turnId}, features:['dispatch', ...recording === undefined ? [] : ['contitext-recording']],
        context:{contitext:{project,handoff,recording}}, task:{work:{stage:'make',allowedResults:['ready_for_review']}}} as unknown as RemoteWork;
      const submitted: TurnResultInput[] = [];
      tools.begin(work, async()=>{}, async()=>false, async value=>{submitted.push(value); return null;});
      const send = (value:unknown) => fetch(tools.url, {method:'POST',headers:{authorization:'Bearer '+tools.token,'content-type':'application/json'},
        body:JSON.stringify({type:'submit_turn_result',turnId,result:{...result,suggestion:value}})});
      expect(await (await send([suggestion,suggestion])).text()).toContain('at most one');
      const first = await send(suggestion);
      if (recording === false) {
        expect(await first.text()).toContain('Recording is off');
        expect(submitted).toHaveLength(0);
        continue;
      }
      expect(first.ok).toBe(true);
      expect(submitted[0]?.suggestion).toEqual(recording ? suggestion : undefined);
      if (recording) {
        expect(await (await send({...suggestion,kind:'question'})).text()).toContain('Only one suggestion');
        expect(submitted).toHaveLength(1);
      }
    }
  } finally { await tools.close(); }
});
