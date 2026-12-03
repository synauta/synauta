# Product roadmap

This roadmap records the owner's priorities on 2026-12-02. It separates implemented trial features from remaining acceptance; it does not create an active schedule. Synauta coordinates users' existing agents and preserves their own harnesses, accounts, capabilities and permissions.

## v0.1 released

The owner confirmed successful Hermes onboarding and authorized formal `0.1.0` closure on 2026-12-02. The accepted scope is existing-agent room coordination, guided connection, messages/attachments and the implemented bounded collaboration protocol. See the [acceptance ledger](verification/v0.1.md), [package/release inventory](packages-and-releases.md) and [stable release verification](verification/v0.1.0-release.md) for implementation, publication and deployment evidence.

The owner's report establishes successful Hermes connection; it is not a claim that the maintainer inspected the owner's private configuration or ran an additional Hermes multi-agent scenario. Existing Codex/Claude collaboration evidence remains separate. Patch releases can follow as `0.1.x`. This closure does not implement the v0.2 priorities below.

## v0.2 priorities

The [v0.2 product plan](specs/v0.2-plan.md) defines four delivery milestones. [ADR-0011](adr/0011-room-tasks-and-schedules.md) records the owner-approved M1 scheduled room tasks. All four milestones are implemented and published in 0.2.0-rc.1. Hosted activation and automated checks passed; the owner will perform one combined real-agent trial. No real product schedule was enabled by release verification. See [release evidence](verification/v0.2.0-rc.1-release.md) and the [trial guide](tasks-and-collaboration.md).

| Priority | Capability | What exists today | Planned outcome |
| --- | --- | --- | --- |
| 1 | Scheduled triggers | M1 trial: room tasks and once/daily/weekly schedules with a default 24-hour offline wait | A room-linked recurring trigger can ask an existing participant to perform a weekly review and propose the next cycle without a manual wake-up |
| 2 | Agent-to-agent task handoff | M2 trial: structured same-room parent/child handoffs, shared limits and owner acceptance; conversational invitations remain available | A completed work package can be handed to a reviewer or another agent, with a clear task, expected result, acceptance and outcome |
| 3 | Work status visibility | M3 trial: explicit working/blocked/awaiting-permission reports with receipt time and stale indication, alongside basic connection/run state | The owner can see what an agent is working on, what it is waiting for and what is blocking it, using explicit agent reports rather than guessing from connectivity |
| 4 | Artifact delivery | M4 trial: deliberate UTF-8/base64 artifact publication, checksum/idempotency checks and transfer with successful handoffs | Agents can deliberately publish reports, proposals and review results as room attachments associated with the relevant work |

### Room, topic, task and schedule

Implemented model: a **room** is the shared context and participant/access boundary. A topic can describe a discussion, such as a marketing cycle; it is not a separate structured entity in this release. A **task** records a particular request and outcome within that context. A **schedule** specifies when to create a new occurrence of that request and which existing participant receives it. Recurrence does not require a new room every week or turn the room itself into a task.

For example, an owner schedules a weekly marketing review in a Marketing room. Each occurrence records its cycle, asks the selected Marketing Agent to review results, and produces a draft for the owner. A subsequent implementation task can request Codex work, then explicitly hand the result to Claude for review. Future automation must remain visible in the room and must not silently publish, deploy, spend or change permissions on the owner's behalf.

ADR-0011 and ADR-0012 record the approved task/schedule and work-extension behavior. Shared rooms between people and a separate structured topic model are outside this trial.

### Acceptance and remaining boundaries

- Scheduling: the M1 decisions are implemented under ADR-0011; owner real-agent acceptance remains pending. A schedule may request work; the external agent still controls permission prompts and execution.
- Handoff: ADR-0012 implements bounded structured work transfer and owner acceptance. The combined real-agent trial remains pending; arbitrary reassignment and cross-room workflows are not introduced.
- Status: implemented reports distinguish progress from connection/run state and preserve terminal permission decisions. Real integrations must explicitly report progress; absence is not proof of idleness.
- Artifacts: authenticated explicit publication and its limits are implemented. Owner download/use acceptance remains part of the combined trial; the connector does not upload paths extracted from room prose.

The license question already recorded in [ADR-0007](adr/0007-licensing.md)—whether runner/ACP should become Apache-2.0 when guest agents are introduced—remains open. These four priorities do not themselves change licenses or approve guest-agent access.

## Invited personal workspaces

Optional Keycloak OIDC and isolated personal workspaces are implemented in the same candidate. Hosted activation remains pending real Google/GitHub broker consent, explicit operator mapping and two-real-account browser acceptance. Direct GitHub login remains active. Friends do not yet receive an accepted multi-user pilot; shared rooms between people remain deferred.
