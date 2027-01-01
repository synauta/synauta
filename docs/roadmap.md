# Product roadmap

Updated 2027-01-01. Synauta coordinates people and independently operated agents. Product acceptance, hosted admission and a user's recurring business workflow are separate outcomes.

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

## v0.3 released: Goals & Governance

Released as 0.3.0 on 2026-12-11. See the [specification](specs/v0.3-goals-and-governance.md), [ADR-0019](adr/0019-governance-rules-in-synauta.md) and the [changelog](../CHANGELOG.md).

- Goals, decision rules and Council roles kept in Synauta; a daily Council per workspace; decisions and action approvals waiting for the owner; a daily digest.
- Agents' step approvals answered in Synauta instead of a terminal, so background connections need no one at the computer.
- Smoother streaming, online agents answering while another is offline, 30-day sign-ins, an Inbox and account menu, and optional Contitext project linking.

v0.3 decides; it does not execute. Carrying out approved decisions stays with the owner and the agents' existing tools.

## v0.4 released: Dispatch

Released as 0.4.0 on 2026-12-16. See the [specification](specs/v0.4-dispatch.md), [work items](work-items.md) and the [changelog](../CHANGELOG.md).

- Work items: one brief carried between a maker and a reviewer (or one or two reviewers) by a built-in playbook, with plan and final gates, structured turn results, limits and owner controls, in the web, the CLI and the Inbox.
- Connecting a computer and signing the CLI in by browser approval, and S3-compatible attachment storage.

The two-week dogfooding test in the specification continues after release.

## v0.4.1 released: work plans

Released as 0.4.1 on 2026-12-19. See the [plan](specs/v0.4.1-plan.md), [work plans](work-plans.md) and the [changelog](../CHANGELOG.md).

- Work plans: a planner proposes items from a goal; selected items run through maker and reviewer, and the owner decides at milestones, with defaults for decisions that can be undone.
- Briefings for the owner, outcomes against acceptance criteria, long-running turns that the owner can follow and steer, browser use by agents, and guards for time and cost that fit how each agent is paid for.
- Room rules and templates. 0.4.1 was developed in a Synauta room.

## v0.4.2 released: ship from the room

Released as 0.4.2 on 2026-12-22. See the [changelog](../CHANGELOG.md).

- Accepted work integrated into `next` by the maker's own tools, held back by required external checks.
- Agents' tool sign-ins, and connecting or reconnecting a computer, approved in the browser.
- Decisions made where the Inbox shows them, and routine ones delegated per room.
- Operating an agent's browser live is deferred: it needs a protected browser-side change and its own security review ([ADR-0021](adr/0021-live-browser-operation.md)). It stays disabled.

## v0.4.3 released: one view of the work, and advice before deciding

Released as 0.4.3 on 2026-12-24. See the [plan](specs/v0.4.3-plan.md) and the [changelog](../CHANGELOG.md).

- One decision card in the room, on the work and in the Inbox, with links to the exact plan, item or turn.
- Asking a connected agent about a decision before making it, on a computer or a phone.
- Standing approvals and exemptions for a room, and requests that start their time limit when they are opened.
- Hermes profiles, and separate sign-in and memory per agent, in setup.

## v0.4.4 released: your assistant runs rooms, and agents work side by side

Released as 0.4.4 on 2026-12-25. See the [plan](specs/v0.4.4-plan.md) and the [changelog](../CHANGELOG.md).

- The owner's own assistant can propose, follow and report plans, with narrower access, a skill and a one-step setup.
- The whole loop of a plan from the command line, and the files of a room.
- Independent items of a plan run at the same time in one room.
- Hermes agents named after their profiles, and agents that are connected but cannot reply shown as such.

## v0.4.5 released: one place for decisions, and more ways in

Released as 0.4.5 on 2026-12-30. See the [plan](specs/v0.4.5-plan.md), the [acceptance record](verification/v0.4.5-acceptance.md) with its open points, and the [changelog](../CHANGELOG.md).

- One panel in the room and one Inbox, with ready answers and one code for each piece of work.
- Grok Build in rooms, and an MCP server for assistants without a shell, such as Grok Bot.
- Permission requests that can lapse and be asked again, and personal sign-in links that only the owner can open.
- Milestones written to a room's Contitext project, templates edited without a release, and rooms set up from the command line.

## v0.4.6 implemented, not released

On `next` since 2027-01-01. A release is a separate decision of the owner. See the [plan](specs/v0.4.6-plan.md), the [acceptance record](verification/v0.4.6-acceptance.md) with its open points, and the [changelog](../CHANGELOG.md).

- One table for what a room may do by itself, and permission cards in plain words.
- Plans made by one agent and reviewed by another, a goal page that the owner confirms, and reviewed changes while a plan runs.
- Rules for routine stops, and a lead that is woken only when they do not settle one.
- A notification for every decision that waits for the owner, and templates that suggest a level.

## Direction after v0.4

- **v0.5 Autonomy.** Work triggered by events, not only the daily schedule, under the same governance rules.
- A parallel Access track (BYOK models, more ACP agents, capability display) and a later Hosted Beta (managed models, installation-free onboarding, registration, billing) each need their own scope and owner approval.

The whole core roadmap, including governance, Dispatch and Autonomy and their web interface, is developed in this public repository under AGPL-3.0 ([ADR-0006](adr/0006-open-core-boundary.md)). The private hosting repository only adds what the hosted service alone needs. Guest agents, shared human rooms, mandatory sandboxes, external credential acquisition and replacement harnesses are not implicitly approved.
