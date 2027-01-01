# Architecture decision register

Updated: 2027-01-01.

Each numbered ADR has one canonical identifier. A reserved number is not an
accepted decision or an implementation commitment. Read each document's status
and superseding references; older records are not automatically current guidance.

## Recorded decisions

| ID | Document |
| --- | --- |
| ADR-0001 | [Language and runtime](0001-language-runtime.md) |
| ADR-0002 | [State authority](0002-state-authority.md) |
| ADR-0003 | [Runner contract](0003-runner-contract.md) |
| ADR-0004 | [Structured replies](0004-structured-replies.md) |
| ADR-0005 | [Read-only rooms](0005-read-only-rooms.md) |
| ADR-0006 | [Public product and private hosted operations](0006-open-core-boundary.md) |
| ADR-0007 | [Licensing](0007-licensing.md) |
| ADR-0008 | [External-agent ownership](0008-external-agent-ownership.md) |
| ADR-0009 | [Agent identity and room context](0009-agent-identity-and-room-context.md) |
| ADR-0010 | [Agent connection setup](0010-agent-connection-setup.md) |
| ADR-0011 | [Room tasks and schedules](0011-room-tasks-and-schedules.md) |
| ADR-0012 | [Task handoff, work reports and artifacts](0012-agent-work-extensions.md) |
| ADR-0013 | [Personal workspaces and brokered sign-in](0013-user-workspaces-and-oidc.md) |
| ADR-0014 | [Bounded concurrency and execution-only time budgets](0014-concurrency-and-execution-limits.md) |
| ADR-0019 | [Governance rules live in Synauta](0019-governance-rules-in-synauta.md) (supersedes ADR-0017 and the governance parts of ADR-0002) |
| ADR-0020 | [Who decides in a room](0020-room-decision-model.md) |
| ADR-0021 | [Live browser operation](0021-live-browser-operation.md) (see review gate) |
| ADR-0022 | [Protected browser dispatch](0022-protected-browser-dispatch.md) (draft, pending separate security review) |
| ADR-0023 | [MCP delegated access](0023-mcp-delegated-access.md) |
| ADR-0024 | [Reviewed plans, a lead for the work, and one authorization table](0024-reviewed-plans-lead-authorization.md) (implemented for v0.4.6, not released) |

## Planned v0.3 numbering

The [v0.3 scope draft](../specs/v0.3-goals-and-governance.md) and
[ADR-0018 proposal](0018-approval-requests.md) were imported from the supplied,
renumbered source documents on 2026-12-05. The owner subsequently authorized
staged development, with architecture review before merge/deployment. Standalone
ADR-0015 and ADR-0017 now document the development preview; ADR-0018 remains planned.

| Draft's previous label | Intended destination | Status |
| --- | --- | --- |
| ADR-0011: decision levels | ADR-0015: decision levels | [Development proposal](0015-decision-levels.md) |
| ADR-0012: scheduler | Amend the existing ADR-0011 for overlapping scheduling rules | ADR-0016 held unused; only use it for a genuinely separate, explicitly approved decision |
| ADR-0013: GovernanceSource | ADR-0017: GovernanceSource | [Superseded by ADR-0019](0017-governance-source.md) before release |
| ADR-0014: approval requests | [ADR-0018: approval requests](0018-approval-requests.md) | Imported proposal; parked-wait boundary already accepted in ADR-0014 |

Do not repurpose the accepted ADR-0011 through ADR-0014 for those drafts. Preserve
0015, 0017 and 0018 even if the scheduler becomes an amendment rather than a new
ADR; a numbering gap is preferable to another conflicting reference.

## Historical duplicate ADR-0006

The public/private product boundary retains the canonical ADR-0006 identity.
The superseded owner-authentication document was also labelled ADR-0006. Its text
is preserved as the [historical owner-authentication record](history/owner-authentication.md),
outside the numbered series. This is a numbering correction, not a new acceptance
of its passkey or authentication design. Git history preserves the original path
and label; current references use the historical record or the applicable current ADR.

## Adding or changing decisions

Allocate against this register and the numbered filenames before writing a new
ADR. Keep filename, heading and references consistent. Amend an existing decision
when changing the same policy, or explicitly state what a new decision supersedes.
New architecture still requires the owner approval and independent PR review
specified in [CONTRIBUTING](../../CONTRIBUTING.md).
