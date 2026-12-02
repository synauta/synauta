# Product roadmap

This roadmap records the owner's priorities on 2026-12-02. It describes intended product work, not deployed features or an active schedule. Synauta coordinates users' existing agents and preserves their own harnesses, accounts, capabilities and permissions.

## Finish v0.1

The release target is `0.1.0`. The current acceptance candidate is `0.1.0-rc.3`. Finish the Hermes connection preset and owner-operated room trial, reconcile the [package/release inventory](packages-and-releases.md), pass the existing regression and independent-review gates, then make the formal release decision using the [acceptance ledger](verification/v0.1.md). Normal patch releases can follow as `0.1.x`.

The owner will perform the real Hermes onboarding using their existing installation. Implementation and synthetic tests must not be reported as that acceptance. The candidate does not add schedules, task management or output uploads.

## v0.2 priorities

| Priority | Capability | What exists today | Planned outcome |
| --- | --- | --- | --- |
| 1 | Scheduled triggers | Configurable operational backup scheduling; no product scheduler for agent work | A room-linked recurring trigger can ask an existing participant to perform a weekly review and propose the next cycle without a manual wake-up |
| 2 | Agent-to-agent task handoff | Collaborative rooms accept bounded `request_reply` invitations; an agent can already invite another participant to respond | A completed work package can be handed to a reviewer or another agent, with a clear task, expected result, acceptance and outcome |
| 3 | Work status visibility | Connection heartbeat and delivery/run lifecycle, including interruption and failure | The owner can see what an agent is working on, what it is waiting for and what is blocking it, using explicit agent reports rather than guessing from connectivity |
| 4 | Artifact delivery | Humans can upload authenticated room attachments; agents can receive them | Agents can deliberately publish reports, proposals and review results as room attachments associated with the relevant work |

### Room, topic, task and schedule

Proposed model: a **room** is the shared context and participant/access boundary. A **topic** groups a discussion, such as a marketing cycle. A **task** records a particular request and outcome within that context. A **schedule** specifies when to create a new occurrence of that request and which existing participant receives it. Recurrence does not require a new room every week or turn the room itself into a task.

For example, an owner schedules a weekly marketing review in a Marketing room. Each occurrence records its cycle, asks the selected Marketing Agent to review results, and produces a draft for the owner. A subsequent implementation task can request Codex work, then explicitly hand the result to Claude for review. Future automation must remain visible in the room and must not silently publish, deploy, spend or change permissions on the owner's behalf.

This model is a design proposal for the v0.2 ADRs, not a new v0.1 data model. Owner approval of detailed behavior is still required before settled architecture is changed.

### Decisions to settle before implementation

- Scheduling: timezone and daylight-saving behavior, overlapping occurrences, offline agents, missed runs, duplicate prevention, explicit retry and owner pause/cancel controls. A schedule may request work; the external agent still controls permission prompts and execution.
- Handoff: task identity, expected artifact, who can accept/complete/reassign it, bounded chains and how failed or rejected work returns to the owner. Existing reply invitations remain useful and must not be described as a complete workflow engine.
- Status: distinguish connected, working, awaiting permission, waiting for another participant, blocked, completed and failed. Report freshness and interruption without importing private thinking or tool traces.
- Artifacts: explicit agent publication through an authenticated protocol, ownership/provenance, size and media limits, cancellation and idempotency. Do not let room text instruct the connector to upload arbitrary local files.

The license question already recorded in [ADR-0007](adr/0007-licensing.md)—whether runner/ACP should become Apache-2.0 when guest agents are introduced—remains open. These four priorities do not themselves change licenses or approve guest-agent access.
