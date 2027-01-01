// SPDX-License-Identifier: Apache-2.0
// Defense in depth for text agents write for the room, not a general secret detector.
/** Text an agent wrote for the room, with credentials and local paths removed, on one line and at most `max` characters. */
export function publicText(value:string,max:number):string {
  return value.replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/g,'[redacted]')
    .replace(/Bearer\s+[^\s]+/gi,'Bearer [redacted]')
    .replace(/\b(?:sk-|gh[pousr]_|github_pat_|npm_)[A-Za-z0-9_-]{8,}/g,'[redacted]')
    .replace(/((?:api[_-]?key|token|secret|password)\s*[:=]\s*)[^\s,;]+/gi,'$1[redacted]')
    .replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi,'$1[redacted]@')
    .replace(/(?:file:\/\/|\/(?:Users|home|tmp|private|var)\/|[A-Za-z]:\\)[^\s]+/g,'[local path]')
    .split('').map(ch=>ch.charCodeAt(0)<32||ch.charCodeAt(0)===127?' ':ch).join('').trim().slice(0,max).trim();
}
