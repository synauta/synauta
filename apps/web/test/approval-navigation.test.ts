// SPDX-License-Identifier: AGPL-3.0-only
import { expect,it } from 'vitest';
import { rememberApprovalReturn,takeApprovalReturn } from '../src/approval-navigation.js';
it('preserves only a short-lived internal approval view across sign-in and consumes the return destination once',()=>{
  const values=new Map<string,string>(),storage={getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>{values.set(key,value);},removeItem:(key:string)=>{values.delete(key);}};
  const hash='#approval=11111111-1111-4111-8111-111111111111';rememberApprovalReturn(storage,hash,1000);expect(takeApprovalReturn(storage,1001)).toBe(hash);expect(takeApprovalReturn(storage,1002)).toBeNull();
  rememberApprovalReturn(storage,'https://example.invalid',1000);expect(takeApprovalReturn(storage,1001)).toBeNull();
  rememberApprovalReturn(storage,hash+'&action=approve',1000);expect(takeApprovalReturn(storage,1001)).toBeNull();
  rememberApprovalReturn(storage,hash,1000);expect(takeApprovalReturn(storage,901001)).toBeNull();
  const room=hash.replace('#approval=','#room=');rememberApprovalReturn(storage,room,1000);expect(takeApprovalReturn(storage,1001)).toBe(room);
  rememberApprovalReturn(storage,room+'&action=approve',1000);expect(takeApprovalReturn(storage,1001)).toBeNull();
  for(const kind of ['item','plan']){const card=`${room}&${kind}=22222222-2222-4222-8222-222222222222`;rememberApprovalReturn(storage,card,1000);expect(takeApprovalReturn(storage,1001)).toBe(card);}
  const digest=hash.replace('#approval=','#digest=');rememberApprovalReturn(storage,digest,1000);expect(takeApprovalReturn(storage,1001)).toBe(digest);
});

it('preserves a Council card link without accepting a vote in the fragment', () => {
  const values=new Map<string,string>();
  const storage={getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>{values.set(key,value);},removeItem:(key:string)=>{values.delete(key);}};
  const step='#step=11111111-1111-4111-8111-111111111111';
  rememberApprovalReturn(storage,step,1000);expect(takeApprovalReturn(storage,1001)).toBe(step);
  const id='#decision=11111111-1111-4111-8111-111111111111';
  rememberApprovalReturn(storage,id+'&action=approve');
  expect(takeApprovalReturn(storage)).toBeNull();
  rememberApprovalReturn(storage,id);
  expect(takeApprovalReturn(storage)).toBe(id);
});
