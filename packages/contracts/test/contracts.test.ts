// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { Claim, CompletePost, ContextRange, EventPost, Participant, ReplyRequest } from '../src/index.js';

const runId = '4fc7adba-1732-4b3f-a875-27685de9c1e2';
describe('v1 wire contracts', () => {
  it('accepts round-tripped fenced completion and rejects invalid terminal states', () => {
    const wire = {runId, fencingToken: 1, status: 'succeeded', text: 'Example', nativeSession: null, usage: null, resumed: false, replyRequests: [], attachmentIds: []};
    expect(CompletePost.parse(JSON.parse(JSON.stringify(wire)))).toEqual(wire);
    for (const patch of [{fencingToken: 0}, {status: 'running'}, {secret: 'not-a-real-secret'}, {usage: {costUsd: -1}}]) {
      expect(CompletePost.safeParse({...wire, ...patch}).success).toBe(false);
    }
  });
  it('bounds event sequences, long polls and context ranges', () => {
    expect(EventPost.safeParse({runId, fencingToken: 1, sequence: Number.MAX_SAFE_INTEGER + 1, event: {type: 'delta', text: 'test'}}).success).toBe(false);
    expect(Claim.safeParse({runnerId: runId, waitSeconds: 31}).success).toBe(false);
    expect(ContextRange.safeParse({fromSeq: 4, uptoSeq: 3}).success).toBe(false);
  });
  it('does not allow a model to declare repository tools', () => {
    expect(Participant.safeParse({kind: 'model', adapter: 'example', capabilities: {
      tools: true, nativeSessions: false, streaming: true, cancellation: true, usage: false, readOnlyEnforced: false
    }}).success).toBe(false);
  });
  it('accepts only a single explicit reply target', () => {
    for (const target of ['all', '@all', 'one two', '']) expect(ReplyRequest.safeParse({type: 'request_reply', target, reason: 'Example'}).success).toBe(false);
    expect(ReplyRequest.parse({type: 'request_reply', target: 'reviewer', reason: 'Review this proposal'}).target).toBe('reviewer');
  });
});
