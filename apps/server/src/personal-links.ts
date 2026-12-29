// SPDX-License-Identifier: AGPL-3.0-only
import { lookup } from 'node:dns/promises';
import ipaddr from 'ipaddr.js';
import { SIGN_IN_MAX_SECONDS, type SignInRequestInput } from '@synauta/contracts';

// Only one process holds the URL. Loss of that process fails closed: the card
// offers renewal. Neither a database backup nor a cached card can reopen it.
type Entry = {url: string; expires: number; timer: NodeJS.Timeout};
const links = new Map<string, Entry>();

export function forgetLink(id: string) {
  const entry = links.get(id);
  if (entry) clearTimeout(entry.timer);
  links.delete(id);
}

export function keepLink(id: string, url: string, expiresAt: string) {
  forgetLink(id);
  const now = Date.now();
  const expires = Math.min(Date.parse(expiresAt), now + SIGN_IN_MAX_SECONDS * 1000);
  if (!(expires > now)) return;
  const timer = setTimeout(() => forgetLink(id), expires - now).unref();
  links.set(id, {url, expires, timer});
}

export function currentLink(id: string) {
  const entry = links.get(id);
  if (entry && entry.expires <= Date.now()) forgetLink(id);
  return links.get(id)?.url;
}

export function expiredSignIn(id: string, r: SignInRequestInput) {
  return Boolean(r.expiresAt && Date.parse(r.expiresAt) <= Date.now()) ||
    (r.flow === 'link' && !r.deferred && !currentLink(id));
}

// Resolve only the host, only after an authenticated tap. A public-looking
// name may point at a local service. Never fetch the URL or follow redirects.
export async function publicDestination(host: string) {
  try {
    const records = await lookup(host, {all: true});
    return records.length > 0 && records.every(({address}) => ipaddr.parse(address).range() === 'unicast');
  } catch { return false; }
}
