# ADR-0014: Bounded concurrency and execution-only time budgets

Status: D0 finalized by the owner on 2026-12-05 with scope reductions and
safeguards. D1–D3 merged in PRs #42–#44. D4 prepares the coordinated v0.2.2
candidate, upgrade/trial checklist and rollback plan; release approval is pending.

This decision governs the
[v0.2.2 delivery specification](../specs/v0.2.2-concurrency-and-execution.md).
It amends the execution and admission rules in
[ADR-0011](0011-room-tasks-and-schedules.md) and
[ADR-0012](0012-agent-work-extensions.md). Existing-agent ownership in
[ADR-0009](0009-agent-identity-and-room-context.md) remains unchanged.

## Context

Connector-wide serial execution prevents different agents and rooms from making
independent progress. The existing conversation-chain clock also counts queueing
against a short execution allowance. Generic cancellation labels hide whether
work exceeded a limit, was stopped by its owner, or lost its connection.

Allowing concurrent agent sessions without shared-checkout exclusion would replace
one operational problem with another. Existing repository-binding fields provide
an identity surface, but the current connector sends an empty binding list; the
fields alone do not implement safe admission.

## Decision

### Capacity and repository exclusion

| Boundary | Default |
| --- | --- |
| Registered agent, across its rooms | 3 active runs, configurable from 1 to 5 initially |
| Connector, across its agents | 6 active runs, configurable |
| Room | 1 active run |
| Owner-scoped repository binding | 1 active run |

Effective capacity cannot exceed the local configuration or verified integration
capability. Count only Synauta-dispatched work. Decreasing a limit does not terminate
existing work. Do not fabricate concurrency support for legacy or unverified agents.

All runs using the same repository binding are mutually exclusive, including runs
for different agents, rooms or connectors. Waiting work displays **Waiting for
repository**, consumes no execution budget, and does not hold an agent or connector
slot. Acquire all required resources atomically; no partial allocations may wait
while holding other resources.

Binding registration, owner validation, room association and private local checkout
mapping are required D2 work. Shared-checkout setup must reuse an owner-confirmed
binding rather than minting an identity per room. Reject unknown bindings and
changes that would detach active/queued work. Snapshot the binding on dispatch.
The lock identity is the owner and binding ID, not a room ID, agent ID or display name.

Unbound discussion remains supported and must not be described as repository-protected.
Do not infer sandboxing, read external agent credentials, create worktrees or restrict
the agent's normal permissions. The exclusion coordinates the declared resource;
it does not constrain arbitrary external actions or independently started local work.

No repository-exclusion opt-out ships in v0.2.2. Future configurability requires an
explicit policy decision. A timeout, disconnect or expired lease does not prove
that an external operation stopped. Retain an unresolved repository hold until
termination/reconciliation or explicit owner resolution establishes that it is free.
Run details must offer **Resolve repository hold**, requiring owner confirmation
that the external work has stopped or been reconciled before release. Record the
actor, time and resolution against the held run. Agents & connections must show
the holding run, its room and the time the hold began, with a link to Run details.
These controls are D2 exit requirements; a crash must not leave an unexplained,
unresolvable hold.

### Execution accounting

The accepted defaults are 60 minutes per run and 4 hours of cumulative execution
per workflow, configurable in human units up to 24 hours for each limit. Preserve
existing customized room values and expose an explicit development preset.

Count execution only after admission grants all resources. Include initialization,
tool/model work and live in-session ACP permission prompts. Exclude waiting to
start, waiting between turns, offline waiting and repository/capacity queueing.
The per-run deadline is bounded by the remaining workflow execution allowance.

Use the same accounting meaning for ordinary chains and task families. Handoffs
and retries in a family retain its consumed allowance. Existing explicit owner
continuation semantics, invocation limits and known-cost rules remain separate;
no background retry or settings refresh may silently refill a budget.

Start windows are independent. Preserve the default 24-hour task Wait policy and
the existing Skip policy. Once a task starts, its former start-by deadline does
not become an execution deadline. Additional start-window configuration is deferred.

### Two different kinds of permission waiting

In v0.2.2, a live ACP permission prompt retains its run lease, capacity and repository
hold. It counts as execution until the prompt resolves or that execution ends.
Permission decisions remain with the existing harness and user.

The planned v0.3 approval-request mechanism parks the task at a quiescent execution
boundary and releases the execution lease/capacity. That parked approval interval
is waiting and does not consume execution budget. Resume must revalidate approval
and reacquire the required resources, including repository exclusion, while
preserving earlier consumed execution time. Never release protection around an
external operation merely because its outcome is unknown.

The proposed [approval document](0018-approval-requests.md) uses ADR-0018, replacing
its conflicting draft label ADR-0014. Its source is imported but not implemented. This
boundary records the owner's required compatibility with that future design;
it does not approve or implement the rest of v0.3.

### Fair admission without reservations

Scheduled work becomes eligible at its due time. Ordinary and scheduled requests
share admission and cannot receive permanent priority solely from their request
type. A blocked repository, room or agent does not stop eligible work elsewhere.

Preserve ordinary FIFO and multi-recipient ordering within a room. Compare an
eligible scheduled task with the ordinary queue head using due/enqueue time so
later manual requests cannot indefinitely overtake it. Across rooms, use deterministic
rounds ordered by oldest eligible request time, room ID and request ID. Each room
receives at most one successful dispatch per round before receiving another;
eligibility is rechecked atomically, unavailable rooms are skipped, newly eligible
rooms join the next round with their original request age, and unused capacity
does not remain idle waiting for an ineligible room. Persist rotation state across
claimants and restart. The specification and tests must agree on these rules.

Keep waiting scheduled tasks outside the executable queue until admission, without
using that storage distinction as a priority penalty. Preserve overlap suppression,
bounded catch-up, DST handling, membership checks and owner acceptance.

Reserved scheduled capacity is deferred entirely. No reservation fields, UI or
two-level reservation accounting ship in v0.2.2. Fair admission is not an exact-time
start guarantee; show scheduled time, actual start, delay and the reason for waiting.

### Cancellation, isolation and compatibility

Persist specific reasons for per-run timeout, exhausted workflow budget, owner
cancellation, connection loss and uncertain external outcome. Do not rewrite a
known timeout as generic runner cancellation or owner cancellation.

Each concurrent run has its own lease, event sequence, cancellation state, completion
journal, permission attribution, artifact associations and room tool scope. Cancelling
one run must not cancel an unrelated room. Recovery must not replay uncertain work
or confuse a lost acknowledgement with an unexecuted request.

Negotiate supported limits and concurrency before dispatch. Old connectors retain
supported serial behavior, with upgrade guidance. Unsupported longer limits are
visibly blocked rather than rejected after execution starts or silently shortened.
UI must distinguish configured capacity from actual effective capability.

## Delivery and review gates

1. **D0:** record this decision, the narrowed delivery specification and unique ADR
   numbering. No runtime completion is implied.
2. **D1:** one independently reviewable PR for execution accounting, configurable
   limits and terminal reasons, primarily on the server. Include only the small
   contract/UI/connector changes needed for compatibility and truthful reasons.
   Validate with serial connectors and merge before D2. A merge still requires
   its separate owner decision.
3. **D2:** a separate high-risk PR for connector concurrency, repository registration
   and exclusion, session routing and per-run recovery. Obtain its own independent
   different-model review; a successful D1 review does not cover D2.
4. **D3:** fair admission of existing ordinary and scheduled work only, including
   deterministic tests and the necessary waiting explanations. No reservations or
   new schedule policy.
5. **D4:** combined compatibility validation, owner trial checklist, release and
   rollback preparation. Every implementation PR retains the repository review gate.

Required evidence includes execution-only clock tests, capacity and binding races,
multiple rooms and agents, correct progress/permission/artifact attribution,
cancel/restart recovery, unsupported old clients, due-time eligibility, FIFO and
room rotation, and absence of starvation under sustained ordinary and scheduled work.

D0 approval does not authorize merging a specific implementation PR, creating a
release or deploying it. Public product documents remain separate from private
operational configuration and live diagnostic evidence.

## Consequences

Independent rooms can progress without connector-wide blocking, while shared
declared checkouts remain serialized. Longer work is bounded by configurable
execution allowances rather than time lost in a queue. Repository or capacity
contention can still delay a scheduled start and must be visible.

Higher concurrency requires an upgraded and verified connector. Actual external
side effects cannot be made exactly-once by leases, and filesystem isolation is
not supplied by conversation sessions or binding locks. These limits remain
explicit throughout the rollout.

### D2 implementation choice

D2 uses isolated ACP protocol processes per agent/room/participant/binding context,
not multiplexed active turns in one process. This keeps cancellation, permission
attribution, room tools and public output scoped to one run. Persisted allocation
rows protect both capacity and repository ownership beyond lease expiry. Claim and
configuration transactions acquire an owner admission lock before room/run locks;
completion only releases its own allocation and never acquires that admission lock.
Uncertain work is not automatically replayed or freed.

Integration capability is explicit: an operator-tested maximum is tied to the
reported ACP integration name/version in private local configuration. Missing or
mismatched verification remains at one per agent. Synthetic isolation tests are not
presented as verification of arbitrary third-party agent installations. Verification
of the owner's actual integrations belongs to the D4 trial checklist.
