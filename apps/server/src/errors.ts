// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
export class DomainError extends Error {
  constructor(readonly code: string, readonly status: 400 | 401 | 403 | 404 | 408 | 409 | 413 | 429 | 503 = 400, readonly details?: {minimumVersion:string;protocol:{min:number;max:number};message:string} | {allowed:string[]} | {problem:string} | {message:string;permission?:string} | {checks:{outputKey:string;name:string;reason:string}[]}) { super(code); }
}
