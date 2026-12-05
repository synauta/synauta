# Product roadmap

Updated 2026-12-05. Synauta coordinates people and independently operated agents. Product acceptance, hosted admission and a user's recurring business workflow are separate outcomes.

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

## v0.3 direction: Goals & Governance

Before starting that scope, v0.2.2 completes the approved concurrency and
execution-budget maintenance work. D1–D3 implementation and review evidence are
recorded in [the delivery specification](specs/v0.2.2-concurrency-and-execution.md).
D4 prepares matching server/connector artifacts, compatibility checks, an
[owner trial and rollback checklist](verification/v0.2.2-release-checklist.md).
Source 0.2.2 is a release candidate, not a published or deployed release.

The owner retained Goals & Governance as the intended v0.3 theme on 2026-12-04. Scope and exit criteria remain under discussion; this roadmap does not authorize implementation. Universal Agent Access does not replace this theme.

- A parallel Access track separates BYOK (GPT, Claude, Gemini, Grok and OpenAI-compatible endpoints), Gemini CLI/Goose/OpenCode ACP validation, and capability display. Each needs its own exit criterion, review and release; none is a single v0.3 gate.
- Third-party cloud agents: research and a verification report only, without an implementation promise.
- Managed Models, installation-free onboarding, public registration and billing: later Hosted Beta, requiring separate owner approval before starting.
- Architecture refinements belong in existing ADRs, not a competing principles document. Existing-agent boundaries remain effective until an explicit scoped amendment is accepted.

Guest agents, shared human rooms, mandatory sandboxes, external credential acquisition and replacement harnesses are not implicitly approved. The runner/ACP licensing question in ADR-0007 remains separate when guest agents are considered.
