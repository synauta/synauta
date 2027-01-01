// SPDX-License-Identifier: AGPL-3.0-only
// v0.4.4: who acted, where the owner's assistant did something for the owner. The owner's own work has no actor.
import { createContext, useContext } from 'react';
import type { Message } from '@synauta/contracts';

export type Actor = NonNullable<Message['actor']>;
/** The signed-in owner's name; "you" until it is known. */
export const OwnerName = createContext('you');
/** "Hermes for Sam", after a lead such as "by" or "Changed by". */
export function ActedBy({actor, lead = 'by'}: {actor: Actor; lead?: string}) {
  const owner = useContext(OwnerName);
  return <span className="acted-by">{lead && `${lead} `}{actor.name} for {owner}</span>;
}
