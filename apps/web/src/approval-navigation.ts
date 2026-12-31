// SPDX-License-Identifier: AGPL-3.0-only
const key='synauta.approval-return';
const allowed=/^#(?:(?:room|approval|digest|decision|step|work)=[a-f0-9-]{36}|room=[a-f0-9-]{36}&(?:item|plan)=[a-f0-9-]{36})$/;
/** Keep only an internal read-only destination across the OAuth round trip. */
export function rememberApprovalReturn(storage:Pick<Storage,'setItem'>,hash:string,now=Date.now()) {
  if(!allowed.test(hash))return;
  try{storage.setItem(key,JSON.stringify({hash,expiresAt:now+15*60*1000}));}catch{/* Storage may be disabled; login still works. */}
}
export function takeApprovalReturn(storage:Pick<Storage,'getItem'|'removeItem'>,now=Date.now()):string|null {
  try{const raw=storage.getItem(key);storage.removeItem(key);if(!raw)return null;const value:unknown=JSON.parse(raw);
    if(!value||typeof value!=='object'||!('hash' in value)||typeof value.hash!=='string'||!allowed.test(value.hash)||!('expiresAt' in value)||typeof value.expiresAt!=='number'||!Number.isFinite(value.expiresAt)||value.expiresAt<=now||value.expiresAt>now+15*60*1000)return null;
    return value.hash;
  }catch{return null;}
}
