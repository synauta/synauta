# ADR-0018: Approval requests & notification channels

Source draft: 2026-12-04. Imported for discussion on 2026-12-05.

> Development status (2026-12-05): the owner authorized a concrete plan and staged
> implementation on a development branch, without merge, release or deployment.
> Architecture and UX remain subject to owner review. Existing accepted ADRs and
> agent ownership remain authoritative. See the [implementation plan](../specs/v0.3-implementation-plan.md).

## Status and context

**Status:** Proposed — targets v0.3 (Goals & Governance). Builds on ADR-0002 (governance), ADR-0004 (structured reply requests), ADR-0011 (room tasks and schedules), ADR-0014 (concurrency and execution limits) and the planned ADR-0015 (decision levels). Previously drafted as ADR-0014; renumbered because ADR-0014 is taken in the repository. ADR-0014 already records the boundary this ADR must keep: a parked approval releases the run lease and capacity, counts as waiting rather than execution, and must reacquire all resources, including repository exclusion, on resume.

Coding agents (Codex, Claude Code, Devin, Zed, Cursor) now handle task continuity well. Human approval is the remaining failure point. Each tool handles it inside a single session: the agent either blocks indefinitely or waits a minute or two and proceeds. When the human finally looks, the task is either stuck or the gated part was silently skipped.

Synauta adds three pressures:

- **Volume.** Several agents across several rooms produce many messages. An approval posted as a room message is easily missed.
- **Latency.** The human is often away from the web app. Approvals need to reach them wherever they are.
- **Staleness.** Some approvals are time-sensitive (for example, an order at a given price). Approving an old request must not execute an action whose inputs have changed.

Synauta owns task state, leases and dispatch. Waiting for a human therefore does not need to hold an agent session open, and that is the lever this ADR uses.

## Decision

### 1. Approval requests are first-class objects

An approval request is a PostgreSQL record, not a room message. It records:

- workspace, room and goal or task it belongs to;
- requesting agent instance and the governance rule that required approval;
- the proposed action as structured parameters, plus a human-readable summary;
- a SHA-256 hash of the canonical action payload;
- decision level (ADR-0015), urgency and `expires_at`;
- `on_expiry` behaviour (always `return_to_agent` in v0.3);
- an idempotency key, so retries never create duplicate requests.

The room shows a compact card that links to the request. The request itself lives in a workspace-wide **Approval Inbox**, ordered by urgency and expiry, so it cannot scroll away in a busy room.

Governance decides which actions need a request. Lower decision levels go to the daily digest and do not interrupt the human; only the levels marked for approval create requests.

### 2. State machine

`pending` → `approved` | `rejected` | `expired` | `withdrawn`

- Transitions are one-way and recorded with actor, channel and timestamp.
- The first valid decision wins. Later decisions on the same request, from any channel, are rejected as `already_decided` and every channel shows the final state.
- `withdrawn` is set by the agent or by Synauta when the request becomes unnecessary (task cancelled, goal closed, superseded by a newer request).
- A rejection may carry a short reason, which is returned to the agent.

### 3. Waiting parks the task instead of blocking the agent

When an agent needs approval, its task moves to `awaiting_approval` and the runner lease, capacity slot and repository hold are released at a quiescent boundary (never around an external operation whose outcome is unknown). The agent may continue with other work that does not depend on the decision.

When the request is decided, Dispatch re-queues the task with the decision attached:

- **approved** → resumes at the gated step;
- **rejected** → the agent receives the reason and replans or closes the task;
- **expired / withdrawn** → see below.

No agent session is held open while waiting, so waiting costs nothing and no work is silently dropped.

### 4. Expiry returns the decision to the agent

Each request has a time-to-live (default 24 hours; per-rule overrides such as 5 or 10 minutes for time-sensitive actions). On expiry the request becomes `expired` and the task is re-queued with that outcome. The agent re-evaluates with current context and either:

- creates a **new** request with fresh parameters (never revives the old one); or
- reports that the action is no longer needed and continues or closes the task.

Expiry never auto-approves. A governance rule may not set “approve on timeout”.

### 5. Approval is bound to the exact payload

Approval authorises the payload hash, not the task in general. Before executing, the runner sends the payload hash back; the server verifies it matches an `approved`, unexpired request and marks it `consumed` in the same transaction. A changed payload, a second execution or an execution after expiry is refused.

For actions with external inputs (prices, balances, recipients), the request carries the agent’s stated bounds (for example, maximum price). The executing tool must enforce those bounds; if they cannot be met, the agent must create a new request.

## Notification channels

The Approval Inbox in the web app is the single source of truth. Every other channel is a **notification adapter**: it delivers a request, may accept a decision, and is updated when the request is decided anywhere else.

### Adapter contract

- `deliver(request)` → sends a notification and returns a channel message reference.
- `update(request)` → edits the delivered message to show the final state (approved by whom, expired, withdrawn).
- `decide(signed callback)` → optional; turns a channel action (a button press) into a decision through the same API as the web Inbox.
- Adapters receive only the summary, links and decision tokens they need. Full payloads stay in Synauta.
- Delivery is at-least-once with per-request deduplication; adapter failures never block the request.

### Channels

| Channel | Can decide in channel | Phase |
| --- | --- | --- |
| Web Approval Inbox | Yes | v0.3 |
| Email (summary + link) | No, link to web | v0.3 |
| Outbound webhook (signed) | No, notification only | v0.3 |
| Web push (installable PWA) | No, opens the Inbox | v0.3.x |
| Discord | Yes, buttons, low-risk levels only | v0.3.x |
| Slack, Telegram | Yes, same contract | Later |
| Native mobile apps | Yes | Later |

Web push on an installed PWA gives near-real-time alerts on iOS and Android without a native app, and is the main answer to latency before a mobile app exists.

### Security rules

- A channel identity (for example, a Discord user ID) must be linked to a Synauta user before it can decide. Unlinked users see the request but cannot act.
- Channel decisions use single-use, short-lived decision tokens bound to the request ID, payload hash and linked user; the server verifies the platform’s request signature.
- Governance marks which decision levels may be decided in a channel. Higher levels show only “Review in Synauta”, and the web app requires a fresh sign-in (passkey or equivalent) before approving.
- Channel messages never include secrets, full payloads or private file contents.

### Discord onboarding

Discord is optional and never required. Email and the web Inbox work for everyone. For self-hosted installations, the docs describe creating a bot and an approvals channel. The hosted service offers an “Add to Discord” install that creates the bot and an approvals channel, so the user does not need to understand Discord to use it.

## Open-core boundary

Following ADR-0006, the core must be fully usable self-hosted.

**Public repository (AGPL-3.0-only; contracts Apache-2.0, per ADR-0007):** the approval request model and API, state machine, parking and resume, expiry, payload binding, the web Approval Inbox and room cards, the adapter contract, and the email, signed-webhook, web-push and self-hosted Discord adapters.

**Hosted service (synauta-cloud):** a managed Synauta Discord app and Slack app with one-click install, managed email and push delivery, escalation policies (for example, notify a second approver after 10 minutes), SMS, and longer audit retention.

## Phasing

- **v0.3:** approval request object, state machine, parking and resume, expiry, payload binding, web Approval Inbox, room cards, email and signed webhook.
- **v0.3.x:** web push for the installable PWA; Discord adapter.
- **Later:** Slack and Telegram adapters, native mobile apps, hosted escalation policies.

**Exit criteria for v0.3:** an agent task that needs approval releases its lease and the agent continues other work; approving from the Inbox resumes the task at the gated step; expiry returns the task to the agent, which re-requests or closes; executing with a changed payload, after expiry or a second time is refused; an approval decided in one place shows as decided everywhere.

## Consequences

### Development implementation boundary (2026-12-05)

The local preview implements the owner Inbox, exact-payload consumption and
cooperative parking/continuation. It does not activate a notification channel.
The negotiated `action-approvals` capability makes the new fields/tools explicit;
old connectors continue ordinary work and cannot claim approval continuations.
Only successful quiescent turn completion creates a parked request. Fresh runs
share the task family's prior budget and reacquire ordinary admission. Source
revision, requester, task, run, live fence and exact hash are rechecked at consumption.
The existing **Continue** operation cannot resume an approval-paused chain.

Generic operation names/parameters remain an agent declaration. The server can
enforce single-use permission evidence but cannot prove arbitrary external tool
semantics, override harness permissions or verify remote side effects. An uncertain
consumption response is not retried; the agent must report it without execution.
The UI distinguishes consumed permission from successful external execution.
This note documents the preview; the ADR remains proposed pending owner review.

- Approvals no longer depend on a live agent session or on the human reading a room.
- Adapters are small and replaceable; adding a channel does not touch governance or Dispatch.
- Runners and tools must report payload hashes and enforce stated bounds, which adds work to the runner protocol (a minor protocol addition, announced per the version policy).
- Time-sensitive actions may expire often; agents must be written to re-request cleanly.

## Alternatives considered

- **Approval as a room message with a reply** (current ADR-0004 shape): easily missed in busy rooms and cannot be decided outside the web app. Rejected as the primary mechanism; ADR-0004 replies remain for questions, not approvals.
- **Blocking agent sessions until approval**: reproduces the stuck-task problem and holds compute. Rejected.
- **Auto-approve on timeout**: unsafe and contrary to the governance ceiling principle (ADR-0002). Rejected.
- **Discord-first**: fast for existing Discord users but a barrier for others, and it makes a third party the source of truth. Rejected; Discord is an adapter.
