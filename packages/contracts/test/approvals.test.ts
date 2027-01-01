// SPDX-License-Identifier: Apache-2.0
import { expect, it } from 'vitest';
import { approvalDisplay, publicWorkSummary, ActionPayload, ActionApprovalRequest, CompletePost, canonicalActionJson, canonicalApprovalJson } from '../src/index.js';
const id='11111111-1111-4111-8111-111111111111';
const request={requestId:id,decision:{statement:'Publish a note',rationale:'Owner review required',goal:'release',category:'external_communication',estimatedCostUsd:0,changesGovernance:false,dissent:[]},action:{operation:'publish.note',parameters:{title:'Note',recipients:['example']}},continuation:'Report the outcome.'};
it('canonicalizes object key order while preserving array order and exact scalar values',()=>{
  expect(canonicalActionJson({z:2,a:[1,'1',null]})).toBe('{"a":[1,"1",null],"z":2}');
  expect(canonicalActionJson({a:[1,2]})).not.toBe(canonicalActionJson({a:[2,1]}));
  expect(canonicalApprovalJson(ActionApprovalRequest.parse(request))).toBe(canonicalApprovalJson(ActionApprovalRequest.parse({...request,action:{parameters:{recipients:['example'],title:'Note'},operation:'publish.note'}})));
});
it('bounds payload size, nesting and node count and rejects executable/non-JSON values',()=>{
  for(const parameters of [undefined,Infinity,()=>true,JSON.parse('{"__proto__":{}}'),{constructor:'x'},Array.from({length:64},()=>Array.from({length:64},()=>1)),{a:'x'.repeat(8000),b:'x'.repeat(8000),c:'x'.repeat(8000)}])expect(ActionPayload.safeParse({operation:'publish.note',parameters}).success).toBe(false);
  let nested:unknown=0;for(let i=0;i<12;i++)nested={a:nested};expect(ActionPayload.safeParse({operation:'publish.note',parameters:nested}).success).toBe(false);
  expect(ActionApprovalRequest.safeParse({...request,expiresInSeconds:86401}).success).toBe(false);
});
it('refuses completion that mixes parking with queued actions',()=>{
  const input={runId:id,fencingToken:1,status:'succeeded',text:'Wait for approval.',approval:request};expect(CompletePost.safeParse(input).success).toBe(true);
  expect(CompletePost.safeParse({...input,replyRequests:[{type:'request_reply',target:'peer',reason:'review'}]}).success).toBe(false);
});

it('keeps approval context while removing links and codes even at an old connector cutoff', () => {
  const signIn = {tool:'Example',flow:'device',code:'ABCD-5678',url:'https://example.com/private-marker'};
  const input = {result:{type:'sign_in',signIn},note:'Keep this note'};
  for (const detail of [JSON.stringify(input), JSON.stringify({nested:[JSON.stringify(input)]}), JSON.stringify(JSON.stringify(input))]) {
    const title = 'submit_turn_result ' + signIn.code;
    const safe = approvalDisplay(title,detail);
    expect(safe.title).toContain('submit_turn_result');
    expect(safe.detail).toContain('Keep this note');
    expect(safe.detail).toContain('Example');
    expect(JSON.stringify(safe)).not.toMatch(/private-marker|ABCD/);
    expect(approvalDisplay(safe.title,safe.detail)).toEqual(safe);
    for (const partial of ['ABCD','private-mark']) {
      const cut = detail.slice(0,detail.indexOf(partial)+partial.length);
      expect(approvalDisplay('submit_turn_result',cut).detail).not.toMatch(/private-mark|ABCD/);
    }
  }
  expect(approvalDisplay('submit_turn_result code: ABCD-5678','').title).not.toContain(signIn.code);
  expect(publicWorkSummary('submit_turn_result '+JSON.stringify(input))).not.toMatch(/private-marker|ABCD/);
});

it('leaves shell commands and normal review links intact', () => {
  for (const step of [
    {title:'Run command',detail:JSON.stringify({command:'curl https://example.com/report',code:'ABCD-1234'})},
    {title:'submit_turn_result',detail:JSON.stringify({type:'ready_for_review',outputs:[{url:'https://example.com/report'}]})},
  ]) expect(approvalDisplay(step.title,step.detail)).toEqual(step);
});
