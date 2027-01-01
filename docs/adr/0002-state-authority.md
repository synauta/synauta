# ADR-0002 — Governance and operational state

**Status:** Accepted, 2026-11-30. The governance parts (Git as the authority for charters, goals, policies and roles, activation by merge, proposals as Git branches, and "Git unavailable") are superseded by [ADR-0019](0019-governance-rules-in-synauta.md): rules live in Synauta. The operational-state, configuration, secrets and emergency-control parts remain in force.

**Decision.** Git is the authoritative source for declarative governance state. PostgreSQL is the authoritative source for operational state. Every artifact has exactly one authoritative source; there is no bidirectional synchronization.

| Category | Examples | Authoritative source |
| --- | --- | --- |
| Governance | Charters, goal definitions, policies, agent roles and authorization, ratified decisions | Git (protected branch of a governance repository, separate from project code repositories by default) |
| Application config (non-sensitive) | Adapter types, model names, default timeouts and limits | Static defaults in configuration files, loaded at startup; versioning them in Git is optional |
| Deployment config | Database URL, ports, host paths | Environment or local config file |
| Secrets | API keys, tokens, runner credentials | Secret store or host keychain; never Git, never ordinary DB rows |
| Operational state | Rooms, participants, messages, proposals workflow, approvals, tasks, runs, leases, goal progress, usage, audit events | PostgreSQL |

A value has one authoritative home. Static defaults are loaded from configuration files. Dynamic application configuration and operational state are authoritative in PostgreSQL, and per-room or per-agent settings may only narrow what governance allows. Rooms never requires a Git repository.

**Activation.**

1. Approval is a merge to the protected governance branch by an approved human identity. The mechanism is not tied to GitHub: any Git platform that can verify the approving human's identity (protected branches, signed commits or equivalent) is supported.
2. A merge does not activate anything by itself. Synauta validates schema, authorization scope and compatibility, verifies the approver, and only then activates the revision.
3. PostgreSQL holds an immutable, validated snapshot of the active revision with its commit SHA. The runtime reads the snapshot, not the files.
4. An invalid revision is rejected; the previous active revision stays in force and the owner is notified.
5. Every governance-sensitive run and decision records the revision it ran under.

**Proposals.** The content of a governance change is a Git branch or pull request. PostgreSQL stores only the workflow record (author, discussion, status, PR and commit references), never a copy of the content.

**Agents.** Agents may propose governance changes. Agent credentials never have write or merge rights on the protected governance branch, so no agent can widen its own authority.

**Changes during execution.** Loosening changes apply to new runs only. Tightening changes apply immediately; runs that exceed the new bounds are cancelled with a recorded reason.

**Emergency and runtime controls.** Controls that stop or narrow activity are written directly to PostgreSQL and take effect immediately, without Git. Each has its own release path; only governance revocations need the governance process.

| Control | Effect | Release |
| --- | --- | --- |
| Pause room | Room stops dispatching | An authorized user resumes it directly |
| Stop chain | Cancels queued and active runs in the chain | An authorized user starts a new chain |
| Emergency system pause | All dispatch stops system-wide | An authorized administrator lifts it |
| Governance authorization revocation | An agent's authority is narrowed immediately | Restored only through governance approval |

**Git unavailable.** Normal work continues under the last active revision. No new revision can be activated. Emergency controls are unaffected.

**Ceiling principle.** Governance defines the ceiling. Operational and room configuration may narrow it and never widen it.

**Initial implementation.** Rooms uses PostgreSQL for all application and operational state, plus explicit Markdown export. No Git sync, PR approval flow, reconciler or governance revision management is built until a governance feature requires it.

**Non-goals.** Git as an operational database; committing messages, heartbeats or events; bidirectional synchronization; requiring users to operate Git for normal use; building governance infrastructure ahead of the features that need it.
