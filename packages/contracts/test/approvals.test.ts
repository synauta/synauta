// SPDX-License-Identifier: Apache-2.0
import { expect, it } from 'vitest';
import { ActionPayload, ActionApprovalRequest, CompletePost, canonicalActionJson, canonicalApprovalJson } from '../src/index.js';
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
