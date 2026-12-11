# Product roadmap

Updated 2026-12-11. Synauta coordinates people and independently operated agents. Product acceptance, hosted admission and a user's recurring business workflow are separate outcomes.

## v0.1 released

Existing-agent rooms, guided Codex/Claude Code/Hermes connections, shared messages/attachments and bounded collaboration were accepted and published. See [release evidence](verification/v0.1.0-release.md).

## v0.2 released

The owner accepted scheduled multi-agent execution and the combined M2-M4 trial, then authorized stable publication. The initial stable 0.2.0 connector, server image and Homebrew formula were published; clean installation and hosted preservation checks passed. See [acceptance](verification/v0.2-acceptance.md), [checklist](verification/v0.2-release-checklist.md) and dated [publication ledger](verification/v0.2.0-release.md).

| Milestone | Delivered capability |
| --- | --- |
| M1 | Room-linked once/daily/weekly tasks, multi-agent recipients, default 24-hour offline wait and explicit owner acceptance |
| M2 | Same-room structured handoff with source artifacts, parent/child results and bounded family limits |
| M3 | Explicit working/blocked/awaiting-permission reports, separate from connectivity, with stale indication |
| M4 | Selected artifact bytes, authenticated integrity checks, room/task attachments and handoff delivery |

Room is the context/membership boundary; a task is a concrete request; a schedule creates recurring occurrences. A topic is not a separate structured entity. A weekly marketing cycle uses these capabilities without a new room each week. External agents retain their permissions and billing. Contitext is optional and independent.

Optional OIDC personal workspaces and the account experience ship in 0.2. The owner verified linked GitHub/Google logins. Two-real-account isolation remains a hosted gate before wider invitation, explicitly deferred until after stable publication. Open registration is not enabled.

## v0.2.1 maintenance

Version visibility, connector compatibility notices and explicit manual upgrades are implemented and reviewed. See the [upgrade guide](upgrading.md), [implementation checks](verification/v0.2.1.md) and [publication ledger](verification/v0.2.1-release.md) for actual distribution and hosted status. This does not expand the v0.3 scope or enable public registration.

## v0.2.2 maintenance released

Per-agent concurrency, execution budgets that exclude queue waits and fair scheduling across rooms. See [the delivery specification](specs/v0.2.2-concurrency-and-execution.md) and [release checklist](verification/v0.2.2-release-checklist.md) and [publication ledger](verification/v0.2.2-release.md).

## v0.3 candidate: Goals & Governance

Source 0.3.0 is a release candidate, not yet published or deployed. See the [specification](specs/v0.3-goals-and-governance.md), [ADR-0019](adr/0019-governance-rules-in-synauta.md) and the [changelog](../CHANGELOG.md).

- Goals, decision rules and Council roles kept in Synauta; a daily Council per workspace; decisions and action approvals waiting for the owner; a daily digest.
- Agents' step approvals answered in Synauta instead of a terminal, so background connections need no one at the computer.
- Smoother streaming, online agents answering while another is offline, 30-day sign-ins, an Inbox and account menu, and optional Contitext project linking.

v0.3 decides; it does not execute. Carrying out approved decisions stays with the owner and the agents' existing tools.

## Direction after v0.3

- **v0.4 Dispatch.** The owner starts one piece of work and agents hand it to each other through Contitext handoffs, stepping in only for decisions. See the draft [specification](specs/v0.4-dispatch.md). The first acceptance scenario is an implement → hand off → test and review → hand off back loop between two agents that today needs manual copy and paste. Multi-repository rooms and device-code connection are also planned here.
- **v0.5 Autonomy.** Work triggered by events, not only the daily schedule, under the same governance rules.
- A parallel Access track (BYOK models, more ACP agents, capability display) and a later Hosted Beta (managed models, installation-free onboarding, registration, billing) each need their own scope and owner approval.

The whole core roadmap, including governance, Dispatch and Autonomy and their web interface, is developed in this public repository under AGPL-3.0 ([ADR-0006](adr/0006-open-core-boundary.md)). The private hosting repository only adds what the hosted service alone needs. Guest agents, shared human rooms, mandatory sandboxes, external credential acquisition and replacement harnesses are not implicitly approved.
