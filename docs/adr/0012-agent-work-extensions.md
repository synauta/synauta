# ADR-0012: Scoped task handoff, work reports and artifacts

Status: implementation contract within the owner's authorized v0.2 scope, 2026-12-03. The owner chose to test M1–M4 together; M1 real-agent acceptance is deferred, not claimed passed. Implement and verify each milestone in sequence, then independently review the complete candidate before release.

D0 amendment, 2026-12-05: [ADR-0014](0014-concurrency-and-execution-limits.md)
aligns ordinary chains and task families on cumulative execution accounting for
v0.2.2, excluding queued intervals while retaining shared family allowances.
Live ACP permission prompts still count as execution. Future parked approval
requests release execution leases and count as waiting; their design is reserved
as ADR-0018. This amendment is a design boundary, not an implemented approval flow.

## Existing boundaries

Use the existing room, task, runner lease and ACP session. Each agent retains its account, harness, tools, credentials and permissions. No replacement agents, model providers, credential import, mandatory sandbox, new repository or storage service is introduced. Human-only rooms remain owner-directed. Product text and documentation are English.

## Negotiation and compatibility

Keep the v1 protocol. New clients optionally register named extensions; the server echoes their accepted intersection and snapshots it on each claimed run. Only negotiated claims include extension context. Legacy registration and claim payloads retain their previous shape. A new client can fall back to legacy registration on an old server and does not send unsupported fields or offer extension actions for that turn. Updating the connector is required to use the new ACP tools, but not to preserve existing conversations or M1 scheduling.

## M2: A bounded task handoff

A negotiated active task turn can explicitly call `handoff_task` in a collaborative room. It supplies an idempotency ID, another participant's handle, a title, instructions, expected result and optional same-room references. The parent task is determined from the fenced run, never trusted from the caller. Text mentions cannot create tasks.

Handoffs are queued locally and committed with the successful terminal reply. They do not begin while the source is still working. Cancelled, expired, failed or stopped turns cannot create children. The server validates membership, current room mode, active parent, references and limits. Rejections remain visible in the parent task and room; a local tool acknowledgement means queued for validation, not completed work. Completion replay creates no duplicate child. The source reply and its explicit output attachments accompany accepted handoffs.

Each child has a parent/root link and source-run identity. A family allows at most eight tasks and four handoff levels, additionally bounded by the root room's follow-up limit. The root snapshots the room limits. All family attempts and ordinary reply invitations share its invocation, cumulative active execution-time and known-cost allowance; child creation and owner retries do not reset those counters. Existing per-chain limits still apply. Offline waiting does not consume active execution time; each child has a 24-hour start window. Unknown cost remains explicitly unmetered, never represented as a guaranteed spending cap.

A parent remains active while a descendant is active. Successful replies across the family become reply received; failed, rejected or cancelled child work requires owner attention. Acceptance remains a separate owner action. Cancelling a task cancels its descendants, best effort for already running agents. Retrying a parent with existing children is rejected; retry the affected child or create a new owner request, avoiding silent duplicate delegation. Replies and rejected handoffs remain auditable.

A descendant cannot be retried beneath an accepted or cancelled ancestor. A retry reacquires its root schedule's single active-family slot and conflicts with a newer active occurrence. It reopens its ancestors under the same room lock used for acceptance, cancellation and due processing. Exhausted family allowances leave waiting work in Needs attention without executing it; the schedule slot is released once no execution remains. Ordinary chain continuation cannot reset family counters. Additional family allowance requires a new owner-created task; v0.2 has no implicit budget refill.

## M3: Explicit work reports

A negotiated live turn can report working, blocked or awaiting permission with a short public summary. Reports carry the run fence and monotonic event sequence. Expired, cancelled, terminal, cross-run or unsupported reports are rejected. Server receipt time determines freshness; a stale report is labelled separately from connection heartbeat and run state. Reports never mark a task complete or grant permission.

ACP permission requests produce a generic awaiting-permission report, and resolution produces a generic working report. Decisions remain with the existing permission handler. Private thoughts, raw tool calls/results and command arguments are not forwarded. Explicit summaries are length-bounded and filtered for common secrets and local paths; this is not a claim to detect every possible secret. The agent is instructed to supply public summaries only. Detailed status is unavailable for older clients.

## M4: Explicit artifact publication

`publish_artifact` accepts a display filename and UTF-8 or base64 content deliberately supplied by the active agent. The agent reads or generates content using its own permitted tools. The connector never opens a caller-supplied local file path or scans its filesystem. An artifact is queued for publication with the successful response, not automatically inferred from prose or tool traces.

Validate filename, encoding, per-file room limit, eight-file count and a bounded total byte size locally and on the server. Snapshot immutable bytes for the current turn; idempotency IDs prevent duplicate local selection and upload retries. Use existing fenced run-file upload, media validation, hashes, room/owner ownership and completion association. Cancellation/failure cannot publish attachments into room history; unlinked uploads remain subject to existing cleanup. The resulting attachment retains its run/task provenance. A handoff can refer to these published outputs. No MinIO/S3 migration is required.

## Acceptance

Exercise each milestone with synthetic fixtures, real PostgreSQL, stale/cancel/replay and compatibility cases, browser state checks and an independent different-model review. Then provide one end-to-end owner checklist: schedule a task, hand it to another agent, inspect reported state, receive an artifact and accept the result. No real agents, paid model calls, production schedules, release or deployment are inferred from a test fixture.
