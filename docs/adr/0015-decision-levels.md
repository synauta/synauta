# ADR-0015: Decision levels and Council records

Status: proposed architecture; implemented in the v0.3 development preview for owner review.
Date: 2026-12-05.

The owner authorized staged implementation, not merge, release or deployment.
This record applies the architecture principles from the v0.3 scope draft; it
extends [ADR-0002](0002-state-authority.md) and retains
[ADR-0008](0008-external-agent-ownership.md). It does not replace agent permissions.

## Decision

Council is a workflow in an existing room, represented by an ordinary task family.
It captures the active governance revision, agenda and explicit participant/role
mapping when it starts. At least two distinct registered agent instances must be
selected, with a proposer and a different reviewer. Vendor/model independence is
not inferred from display names. Selected agents retain their existing harnesses.

Only assigned participants can receive Council invitations or task handoffs.
Descendants inherit the same revision and family execution/cost limits. A runner
must negotiate `governance-decisions` before receiving governed work. Ordinary
room work remains compatible with older connectors.

Decision levels are computed by code:

| Level | Meaning in this planning workflow |
| --- | --- |
| L0 | Record without interrupting the owner |
| L1 | Record for internal progress and digest; no external execution grant |
| L2 | Owner decision required |
| L3 | Forbidden by policy; cannot approve through the queue |

Rules are evaluated in order; the final optional default otherwise falls back to
the charter. An agent can request a higher level, never lower the code result.
A governance change has an L2 floor. Unknown cost has an L2 floor when cost rules
exist. An unknown category or goal is held for correction, cannot be approved,
and cannot make an otherwise forbidden L3 proposal approvable. Protocol-invalid
or oversized tool requests are rejected before persistence; they are not silently
accepted as decisions. Returned MCP errors let the agent correct its request.

Persist every accepted proposal's classification input, computed rule/level,
statement, rationale, dissent, goal, room, run, Council and revision. Completion
retries are idempotent. A decision is accepted only with a successful, fenced
Council turn; it never authorizes the turn's external tools retroactively.

L2 actions are first-writer-wins with an append-only action record. Ask requires a
question. Approve against a superseded revision is refused; start a fresh Council.
A rejected, approved or asked decision cannot be overwritten. Recent Ask items
appear in the next agenda; tracking a question as fully addressed is future work.

Goal definitions stay in Git. Owner progress is a separate observation in the
database; it does not edit the goal's outcome or success criteria. Agents receive
bounded progress, recent room activity and questions in their Council instructions.
The full agenda is retained for audit; the current prompt prioritizes four goals.

## Execution boundary

A planning decision is not an [ADR-0018](0018-approval-requests.md) action approval.
This preview does not park/resume execution, consume action hashes, grant agent
terminal permissions or send notifications.
Those are separately tested implementation slices in the
[implementation plan](../specs/v0.3-implementation-plan.md).

Independent agents can use tools outside Synauta. Synauta's classification and
queue are coordination controls, not a security sandbox over those tools. Costs
that an agent does not report remain unknown; time limits can still be enforced.

## Proposal and record projection follow-up

Typed proposals bind their affected governance files and optional PR reference to
the Council's exact source commit. Read-only verification checks immutable base/head
comparison evidence and the PR's repository, base branch and current status. A
different assigned reviewer links a separate decision through `reviewOf`; this is
registered-agent independence, not proof of different underlying models or humans.

Final decision exports freeze once by decision ID. They contain the complete
primary decision and bounded review references/excerpts with hashes so accepted
review volume cannot make a record permanently unexportable. Later reviews remain
in the application. A separately configured writer can create the record in an
operator-selected Git destination after the owner sees and confirms that destination.
Retries compare exact bytes; conflicting files are never overwritten. The read-only
source credential is not escalated. Neither projection nor planning ratification
activates governance; protected human-merge verification still controls activation.

## Verification and consequences

Use synthetic ACP, database and UI tests for decisions, idempotency, owner
isolation, handoff/invitation boundaries, retries and connector downgrade. Review
new protocol fields against the previous server and client feature negotiation.
Live usefulness and genuine disagreement require an owner-chosen project later.
