# ADR-0011: Room tasks and scheduled requests

Status: Accepted by the owner, 2026-12-03, with a 24-hour offline wait as the default and Skip retained as an option. M1 implementation is authorized; no real schedule is enabled by this decision.

D0 amendment, 2026-12-05: [ADR-0014](0014-concurrency-and-execution-limits.md)
accepts execution-only time accounting, bounded cross-room concurrency, repository
exclusion and fair ordinary/scheduled admission for v0.2.2. Its delivery specification
replaces the historical per-runner serialization, chain wall-clock and fallback-only
admission rules below when implemented. Reserved capacity is deferred. This note
records the accepted design change, not a completed runtime rollout. Future v0.3
scheduler revisions should amend this decision where they address the same policy;
see the [ADR register](README.md).

## Trial feedback amendment: multiple recipients and room presentation

The owner requested task targeting equivalent to a room `@all` on 2026-12-04. The form now accepts one or more participants, with **Select all current agents** as a selection shortcut. The saved `participantIds` list is explicit, ordered, unique and bounded to 16. `participantId` remains its first item for compatibility; requests and stored definitions without the new field remain single-recipient. Every recipient is validated against the owned room. Text mentions cannot add targets, and future room members are not silently enrolled in an existing schedule.

A multi-recipient request waits outside the FIFO until every selected connection is available; Skip applies to the whole occurrence. Admission queues one run per saved recipient in one transaction and one existing chain, in the saved room order. This is direct owner authorization, valid in Human-led rooms as well as Collaborative rooms. Agent-initiated invitations retain the separate mode check. Attempts, partial failures, owner acceptance, cancellation, retry and schedule-overlap rules apply to the whole chain. All runs share existing time, invocation and family allowances. No agent permissions are changed.

Task-associated messages carry presentation metadata when read through room history. The web groups them into an expandable room discussion, offers a wider Markdown task detail view with links back to messages, and labels scheduled time separately from latest start. Durable messages remain the source of truth. SSE is supplemented with bounded history catch-up and stream recovery on silence, visibility restoration, connectivity restoration and task-panel close.

The original single-recipient design below remains the historical M1 baseline; this amendment extends recipient selection and presentation without changing the runner protocol or adding database tables.

## Purpose and boundary

An owner can ask an existing room participant to perform recurring work, such as a weekly review and next-cycle proposal. The owner creates the request in the web app. Synauta persists the request, delivers it through the existing connection when eligible, and makes its outcome visible in the room.

The participant is an existing registration and room seat, not a new agent, account or model configuration. The connection and agent computer must be running. Synauta does not wake a computer, install a service, approve harness permissions, read external credentials or grant repository access. Scheduled work uses the agent's existing account and may incur its normal charges. Creating a schedule authorizes the specified recurring request; it does not change the agent's authority. Permission prompts keep their current behavior.

This extends ADR-0002 operational state and ADR-0009 agent ownership. It does not introduce governance repositories, guest agents, a new harness, a queue service or new licenses. The task handoff, detailed status and artifact milestones are separate follow-ups in the [v0.2 plan](../specs/v0.2-plan.md).

## Product objects

| Object | Meaning | Authoritative state |
| --- | --- | --- |
| Room | Shared discussion, membership and access boundary | Existing PostgreSQL room |
| Task | One requested piece of work and its result; belongs to one room | PostgreSQL task and append-only task events |
| Schedule | Owner-authored rule that creates task occurrences in that room | Versioned PostgreSQL schedule configuration |
| Occurrence | One scheduled due time, including missed/skipped outcomes | PostgreSQL occurrence with a unique schedule/due-time key |
| Attempt | One authorized delivery of a task through the existing run/chain machinery | Task-attempt reference to existing runs/chains |

Repeated weekly work stays in one room; each week gets its own task. A task has a title, instructions, one selected room participant, optional desired-result text, and references to already shared messages or attachments in that room. The task stores its instruction/target snapshot. Renaming an agent label cannot silently select another registration. A topic can remain an ordinary discussion label initially; creating a separate topic or project is not required.

## Owner flow

1. Open a room and choose **Tasks → New task**.
2. Enter **Title**, **Instructions**, and optional **Expected result**. Select one of the room's existing agents. If none is suitable, use the existing add/connect flow.
3. Choose **Run now**, **Once**, **Daily**, or **Weekly**. Weekly can select weekdays. Recurring rules use a visible named timezone and local time, not raw cron. Show the next three due times before saving. One-time requests show an exact timestamp and zone.
4. For scheduled work choose **If unavailable: Wait up to 24 hours / Skip this occurrence**. The wait is a start-by limit, not an agent execution timeout. The owner-approved initial UI default is 24 hours. The creation summary explains that the agent computer and connection must be online and normal account charges/permission rules apply.
5. Save the task or schedule. A schedule does not execute an extra immediate test. **Run now** is a separate explicit action and does not move the recurring calendar.
6. At the due time a visible system entry and task card identify the schedule, intended agent, due time and instructions. Replies remain in room history and are linked to the task.
7. Open the task to view replies and attempts, **Mark complete**, **Retry**, or **Cancel task**. Manage future occurrences with **Pause schedule**, **Resume**, **Edit**, or **Archive schedule**.

The first implementation provides a room Tasks panel with separate **Tasks** and **Schedules** views, plus compact task cards in history. It does not add another top-level agent-management entry point. Human-only rooms accept owner-created scheduled requests; they still disallow agent-initiated follow-ups. Collaborative rooms retain their existing bounded reply invitations.

## Task outcomes and honest status

| State shown to the owner | Meaning |
| --- | --- |
| Waiting | Not yet claimed; explain agent offline, room paused, or room busy |
| Running | A delivery has been claimed; this alone is not detailed agent work progress |
| Reply received | The attempt and its admitted follow-ups ended successfully; owner review is pending |
| Needs attention | A failed/interrupted delivery, stopped/limited chain, invalid target, or an unknown external outcome |
| Completed | The owner explicitly accepted the task result |
| Cancelled | Owner cancelled this task; retain any late-result/unknown-outcome evidence |
| Missed | The request was never started before its start-by deadline |
| Skipped | Suppressed by the selected skip policy or a previous active occurrence |

A successful model/agent turn does not prove the work request was satisfied. M1 does not infer completion, blocked reasons or progress from generated prose. An owner can complete a task only after execution is terminal; completing it cannot silently detach an active delivery. Partial replies remain visible even if a later follow-up fails. A retry is a new explicit attempt on the same task, with a warning that prior external actions may already have happened. It never automatically replays an interrupted attempt. Retry is allowed from Reply received, Needs attention, Missed, Skipped or Cancelled only after all prior runs and pending invitations are terminal; a paused chain must first be stopped or resolved. Completed tasks remain accepted historical records; create a new task instead of reopening them. A retry preserves the original request/participant snapshot, rechecks current membership and permissions, and gets a fresh 24-hour start window from the owner action, regardless of the original calendar deadline. Invalid targets require a new task with an explicitly selected valid participant. For schedule-linked tasks, Retry and Run now use the same single-active-task slot: reject the action with a visible conflict if another occurrence/attempt is waiting or executing. These checks serialize with due processing. A manual request can run while its schedule is paused but does not resume it.

## Timing, offline and overlap rules

- Calendar rules preserve the selected local wall time in an IANA timezone. A daily/weekly time that does not exist on a daylight-saving transition is skipped and explained. A repeated local time fires once at its first occurrence. Ambiguous or nonexistent one-time input requires the owner to choose a valid instant. Previews and stored calculations must agree.
- While the server is healthy, due work should be recorded within one maintenance interval (target: ten seconds); exact-time execution is not promised. Database time decides eligibility. PostgreSQL uniqueness and transactions, not a process-local timer, prevent duplicate occurrences.
- **Wait** permits a never-started task to be claimed until `dueAt + 24 hours`. Offline time, room pause and room congestion all consume this window. Deadline is checked again at claim. At `now >= startBy` the task is Missed; an admission at the exact boundary is rejected. Manual **Run now** uses the same bounded wait; the owner can cancel it.
- **Skip** allows one initial eligibility evaluation. If the target is unavailable or the room cannot admit work, mark Skipped. To tolerate the polling interval without creating indefinite waits, an admitted request has the absolute deadline `startBy = dueAt + 60 seconds`, never evaluation time plus 60 seconds. Claims require database time strictly before `startBy`; equality expires the task. If no claim arrives, mark Missed. After downtime beyond that deadline, record Missed without dispatching. The UI describes this as "Skip if unavailable; otherwise allow up to one minute to start."
- At most one task/attempt associated with a schedule may be waiting or executing, including explicit retries and **Run now** from that schedule. The latter creates an idempotent manual task associated with the schedule revision, not a duplicate calendar occurrence, and does not advance the calendar. Standalone manual tasks have no schedule slot. When the next occurrence is due, first expire any overdue waiting task; if an unexpired waiting/executing occurrence remains, record the new occurrence as Skipped with a link to it. **Reply received** or a terminal needs-attention outcome does not block the next calendar cycle. A paused chain with pending work still counts as active.
- Pausing a schedule prevents new occurrences and cancels its never-started pending task. It does not cancel already claimed work; the UI offers **Cancel task** separately. Resume starts from the next future calendar occurrence and does not replay the pause interval. Cancelling one task does not pause its schedule. Archiving a schedule preserves history and has the same execution effect as pause.
- A room pause blocks task claims without extending deadlines. An archived room pauses its schedules, cancels pending requests and applies the existing cancellation rules to claimed work. Restoring a room does not automatically resume schedules. Removing/disabling the selected seat or revoking its connection pauses the schedule and marks its pending task Needs attention. Ordinary temporary disconnection does not retarget it.
- Editing a schedule takes a room lock and creates a new revision. It cancels a never-started old occurrence and affects only future occurrences; running tasks retain their snapshot. Changing room/participant requires an explicit owner edit. Existing room limits continue to apply, and tightening them retains the current immediate-stop/narrowing behavior.
- After server downtime, only the latest due occurrence still within its start window may become waiting work; older occurrences are marked missed, never replayed as a burst. Long gaps use a bounded missed-range event rather than unbounded row creation. A unique recovery cursor and the next due time advance transactionally. Creating/editing a recurring schedule sets its first due time strictly in the future.

There is no claim of exactly-once external side effects. Occurrence creation and dispatch are idempotent in Synauta; a lost connection after execution begins remains an uncertain outcome under the existing fenced lease protocol.

## Integration with the current runtime

Today `RoomStore.claim` serializes work per room and per runner and selects the first eligible queued run. Chain time starts when a chain is initialized. Directly adding a day-long offline scheduled request to that FIFO would block unrelated room work and could consume chain time while waiting.

Instead, a due occurrence persists a task, immutable request snapshot and visible system trigger, but no queued run. Waiting tasks do not reserve a runner or room queue position. On an authenticated runner claim, the server first honors existing eligible room-queue work. When a room has neither an unpaused queued run nor a running delivery, it can select the oldest eligible waiting task for that runner and atomically create and claim its first run. An unpaused queued head blocks task admission even if its target is offline or belongs to another runner; it must not be overtaken. Paused/stopped chains retain the existing claim exclusion. The chain's execution clock starts then. A delayed task receives current bounded room context plus the immutable task request, due time and explicit triggering-message reference; context limits and truncation remain visible.

Admission checks owner, room, participant identity/enabled status, connection status/instance advertisement, deadline and current room limits again. It selects by participant ID and never sends task text through mention-based fan-out. Instructions that happen to contain `@all` cannot broaden the chosen target. Follow-ups require the existing structured action and collaboration checks. Existing manual discussion keeps its current ordering; waiting tasks may become Missed if the room stays busy throughout their start window.

Use the existing runner advisory lock and room row lock, then schedule/task rows in a documented consistent order. The scheduler also takes the room lock before changing its schedules/tasks. Due materialization, task/event/message insertion and cursor advance commit together. Claim, expiry, pause, edit and cancellation serialize on those same records. Every mutation is owner scoped and idempotent; repeating a key with a different body conflicts. Late completion/lease recovery updates the associated task without rescheduling it. All descendant runs of an admitted task carry a task-attempt association; task outcome is reconciled from the entire chain, including paused pending invitations, rather than just the first run.

Implementation must factor shared run admission/claim helpers instead of creating a second execution path with weaker checks. A managed scheduler loop starts only after migrations/readiness and is stopped and drained before the database pool closes. No timer callback spawns an agent process or calls a provider. Multiple server loops are safe because the database owns selection, uniqueness and transaction boundaries. Failure updates readiness/diagnostics without printing task contents or credentials; overdue processing resumes from committed state.

M1 can use the current runner/ACP wire protocol: it delivers normal room context and receives existing completions. Task associations stay server-side. Older 0.1 connectors remain usable for this milestone, subject to regression verification. New work-status/artifact capabilities must be explicitly negotiated in later milestones; do not pretend every connected agent supports them.

## Persistence and API sketch

New operational records are `tasks`, `task_attempts`, `task_events`, `schedules`/immutable revisions and `schedule_occurrences`. Occurrences record due UTC instant, local calendar key, revision and disposition, with a uniqueness constraint per schedule occurrence. Tasks/messages/runs have explicit associations so a task detail view does not scrape message text. Bounded missed-range audit events avoid growing one row per old day during long outages. Store no external executable, profile contents, provider credentials or complete private agent transcript.

Owner-authenticated, CSRF-protected APIs create/list/get tasks and schedules within an owned room, perform explicit task actions, and edit/pause/resume/archive schedules. Cursor-paginate history and return redacted errors. Web **Run now** uses the ordinary create-task route with an idempotency key. The runner cannot mutate schedule configuration through its credential. Agent-authored text cannot create tasks or schedules. The existing authenticated room attachment authorization also applies to task references.

Operational tasks/schedules belong in database backups, not Git. Generic schema, API, UI, tests and docs belong in the public repository. Real schedules/instructions/results/hosts remain private runtime state. The private operations repository only records a reviewed migration/deployment and its backup/recovery checks.

## Acceptance before implementation is called complete

- Web-created once/daily/weekly requests reach the selected existing participant in their room; room history shows source, scheduled time and result. No browser tab needs to stay open.
- Two scheduler workers, restart between transaction steps, repeated HTTP actions and repeated claims produce one occurrence/attempt, with no unapproved replay after an uncertain outcome.
- Clock-controlled tests cover due boundaries, timezone/DST, downtime recovery, revision changes, bounded catch-up, both offline policies, room congestion, overlapping cycles and expiry at claim.
- Offline tasks do not block ordinary room discussion; execution and chain budgets start at admission. Claims preserve existing per-room/per-runner ordering, lease fencing and permission behavior.
- Concurrent pause/edit/cancel/revoke/claim cannot launch cancelled or expired work. In-flight cancellation is best effort, retains late evidence and never claims to undo external actions.
- Task outcomes account for successful, failed and paused follow-up chains; owner completion and explicit retry are distinct from a successful reply.
- Owner/room isolation, CSRF, same-room attachment references, old-client compatibility, backup restore with pending schedules and schema migration checks pass.
- The owner exercises one scheduled request with an existing agent. An actual schedule is enabled only through the owner's explicit UI action. Design review, implementation review, publication and hosted activation remain separate milestones.

## v0.3 development amendment: daily Council

A Council schedule is an explicitly enabled kind of the existing `task_schedules`
record, with saved room/role assignments. It uses the same calendar, occurrence
keys, offline wait/skip, bounded catch-up, room serialization and fair admission.
It does not have a second scheduler. The current verified governance snapshot and
agenda are resolved transactionally for each eligible occurrence. Changing the
charter time/timezone requires owner review before the schedule runs again.
Ordinary schedule editing cannot remove Council governance; manual Run now uses
the same Council creation and allowance checks. Failed, ungoverned occurrences
cannot be retried as ordinary room tasks.

Workspace monthly Council allocation serializes before source and room locks.
The creation month is UTC and uses the same post-lock timestamp for checking and
recording the reservation. It is operational allocation, not provider billing.
Each family reserves its session cap; fully reported closed families release
unused allocation, while unknown costs and unresolved execution holds retain it.
Retrying a closed family must restore its allocation in its original creation
month. Costs in unrelated room work and external agent activity are not included.
No provider spending guarantee is possible for independently billed agents.
