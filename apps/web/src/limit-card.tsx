// SPDX-License-Identifier: AGPL-3.0-only
// A conversation that reached a limit of its room: the owner grants another allowance or stops it.
import { useState } from 'react';
import type { PausedChain } from '@synauta/contracts';
import { api, errorText } from './api.js';
import { submitDecision } from './decision-state.js';
import { CardOptions, CardPart } from './owner-card.js';

export function LimitCard({limit, waitId}: {limit: PausedChain; waitId: string}) {
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  async function choose(action: 'continue' | 'stop') {
    setBusy(true); setError('');
    try { await submitDecision(waitId, () => api(`/v1/rooms/${limit.roomId}/chains/${limit.id}/${action}?pause=${limit.pauseId}`, 'POST', undefined, crypto.randomUUID()), waitId); }
    catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  }
  return <section className="owner-decision" aria-label="Conversation limit reached">
    <strong className="card-step">Needs you · Continue or stop the conversation</strong>
    <CardPart heading="What happened"><p>{limit.explanation}</p></CardPart>
    <CardPart heading="Used so far"><p>{limit.invocations} {limit.invocations === 1 ? 'reply' : 'replies'}, {limit.followups} of them asked for by agents. What was said stays in the room. Replies that still wait have not started.</p></CardPart>
    <p className="decision-question"><strong>Should this conversation go on?</strong></p>
    <CardOptions busy={busy} options={[
      {key: 'continue', label: 'Continue with new allowance', leadsTo: 'The waiting replies go on, and the room\'s limits count from zero again.', tone: 'primary', choose: () => void choose('continue')},
      {key: 'stop', label: 'Stop conversation', leadsTo: 'The waiting replies are dropped. You can write in the room as before.', tone: 'danger', choose: () => void choose('stop')}]}/>
    {error && <p role="alert" className="error">{error}</p>}
  </section>;
}
