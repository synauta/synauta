# ADR-0019: Governance rules live in Synauta

Status: Accepted by the owner, 2026-12-10.
Supersedes [ADR-0017](0017-governance-source.md) in full, the governance parts of
[ADR-0002](0002-state-authority.md) (Git as the authority for charters, goals,
policies and roles; activation by protected-branch merge; proposals as Git
branches; "Git unavailable") and the Git parts of
[ADR-0015](0015-decision-levels.md) (goal definitions in Git; projecting decision
records to a Git destination).

## Context

ADR-0002 made a Git repository the authority for governance: a workspace's rules
were files on a protected branch, activated only after Synauta verified that an
approved person had merged them. ADR-0017 implemented this with GitHub: an
operator-provisioned GitHub App, an installation per repository, approved numeric
GitHub user IDs, branch-protection and merge checks, polling and an optional
webhook, plus a second App to write decision records back to Git.

The design entered the project as an accepted decision inside the foundation
change (#1). The owner did not review it as a separate decision and did not
want it. It does not survive scrutiny:

- **Nobody else reads the rules.** Only Synauta uses them. They are a few
  kilobytes of configuration: the trial set was 1.6 KB.
- **The cost falls on every user.** To set a budget or a decision level, a user
  had to create a repository, install a GitHub App, protect a branch, look up
  installation and user IDs, and merge a pull request. Free private GitHub
  repositories cannot protect branches at all.
- **It demanded far more access than it needed.** A GitHub App reads a whole
  repository. Keeping rules in a project's private code repository gave the
  platform read access to all of that code.
- **Its benefits do not need Git.** "Only the owner can change the rules", a
  version history, decisions traceable to the rules in force, and agents being
  unable to widen their own authority are all ordinary properties of an
  authenticated application with immutable revisions.

## Decision

The owner edits a workspace's rules in Synauta, under **Goals & governance**, as
one YAML document: `charter`, `policies`, `roles` and `goals`. Synauta stores
them in PostgreSQL.

- Only the authenticated workspace owner can save rules, through the web page or
  the owner API. Agents and connectors have no route that changes them.
- Each save is validated with the same bounded schema and becomes a new
  immutable, numbered revision. An invalid document is refused with a list of
  problems and the previous revision stays in force. An unchanged document does
  not create a revision. A save based on an older revision is refused.
- Councils, decisions, approvals and progress keep recording the revision they
  ran under. A tighter save cancels governed work started under looser rules,
  as before. Emergency and runtime controls are unchanged.
- Agents can still suggest rule changes as decisions (`changesGovernance`).
  They reach the owner's Decision Inbox; the owner applies a change by editing
  the rules. There is no automatic application.
- Decision records remain downloadable as frozen Markdown. They are not written
  to any repository.

Synauta has no Git or GitHub dependency for governance: no GitHub App, webhook,
repository access, branch-protection check or approved-user list. Rooms never
required Git and still do not.

## Removed

- `GovernanceSource`, the GitHub reader, polling worker and push webhook
  (`/hooks/github-governance`).
- The decision writer and its GitHub App, and the "publish record" action.
- Proposal fields that referenced commits and pull requests, and the PR check.
- `GOVERNANCE_APP_CONFIG_FILE`, `GOVERNANCE_WEBHOOK_SECRET_FILE` and
  `GOVERNANCE_WRITER_CONFIG_FILE`.
- The offline `synauta governance validate` command and the example repository;
  the editor validates on save and starts from a working template.

Migration 0033 replaces the source table with `workspace_governance`, stores the
document and number with each revision, and drops the Git fields. No released
version contained governance, so no user data is affected.

## Consequences

- Setting up governance needs only a Synauta account.
- Rule history is a list of numbered versions in Synauta rather than Git
  commits. A visual comparison between versions can be added later.
- Users who want rules reviewed like code can still keep a copy in their own
  repository and paste it into Synauta; Synauta does not depend on it.
- Architecture decisions that change what users must set up need the owner's
  explicit review as decisions in their own right, not acceptance inside a
  larger change.
