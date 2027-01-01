# Structured invitation context

An admitted `request_reply` previously stored its reason only in the audit event. The invited participant received the requesting participant's public reply as the trigger, which could omit the actual question supplied to the tool.

The server now appends a system message identifying the requesting participant, target and exact reason, linked to the public reply and parent run. That invitation is the follow-up trigger. Admission, history and queue updates share the same transaction. Rejected requests produce no invitation message. Pending requests admitted after Continue use the same path. There is no migration, wire-schema change, new dispatch mechanism or change to external agent permissions.

## Verification

The regression failed against the original implementation: the next participant received only `My initial review is complete.` instead of the tool's rollback question. The Continue regression also failed because its trigger omitted the pending request's reason.

After the fix, the targeted PostgreSQL suite passed all 12 tests, including reason delivery without repetition in the public reply, visible source and target, completion replay without duplicates, deferred delivery after restart and concurrent Continue, and ignored/rejected requests without invitation messages.

Independent read-only review by GPT-6.1 Sol found no substantive issues in transactional admission, idempotency, context delivery or unchanged permissions. The reviewer inspected tests but did not execute them or access live agents.

Full local validation passed: build/typecheck, lint and public-content checks, 45 unit tests, 49 JavaScript compatibility/operations tests, 8 Python tests and 52 PostgreSQL tests. PR CI verifies the committed result separately.

This change does not configure schedules or introduce a task model. It has not been deployed by this verification step.
