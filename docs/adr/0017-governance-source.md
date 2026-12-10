# ADR-0017: GovernanceSource and verified activation

Status: Superseded by [ADR-0019](0019-governance-rules-in-synauta.md) on 2026-12-10. Removed before release; kept for history.
Date: 2026-12-05.

Extends [ADR-0002](0002-state-authority.md). The owner authorized implementation,
not production configuration, merge or deployment.

## Decision

One personal workspace has one source: a GitHub repository, protected default
branch, relative governance directory, installation ID and explicitly approved
human GitHub user IDs. The directory defaults to `governance`. Other Git platforms
may implement the source interface later.

An operator configures a read-only GitHub App and an owner/repository/installation
allowlist outside Git. Source requests cannot borrow another owner's grant. No
agent's credentials, SSH keys, model settings or billing account are inspected.
Proposal writing needs an agent's own authorized Git tools or a separately
configured writer; the source reader never gains write permissions implicitly.

Activation requires all of:

1. A protected default branch and a complete, bounded tree at an exact commit.
2. A GitHub-verified merged PR whose merge SHA is that head, whose base repository
   and branch match, and whose merger is a User with an approved immutable ID.
3. Verified Git blob identities, regular files, bounded UTF-8 YAML and valid
   cross-file schemas and references. Symlinks, YAML aliases, custom tags and
   duplicate keys are refused.
4. An unchanged head after fetching and an unchanged local configuration generation
   and synchronization fence before committing the revision.

A commit author, email, webhook body, supplied snapshot, open PR, direct push or
bot merge is not approval evidence. The first bundle needs a qualifying merged PR.
GitHub's User classification verifies an account, not the real-world operator of
an automated credential; approved users must keep those credentials under control.

Each accepted snapshot is immutable and tied to its verified commit and merger.
A source error records a safe reason and preserves the last active revision.
Changing source configuration does not activate unverified contents. Polling is
separate from room admission and checks due sources every 30 seconds with a
2-minute reservation. Network reads are bounded and fenced; large installations
may wait longer for the next polling batch.

An optional signed GitHub push webhook only makes a matching source due sooner.
It never activates directly. Verification is HMAC SHA-256 over the raw bounded
body; event contents are not stored as authority or exposed to agents.

## Tightening

Lower budgets, stricter defaults, any policy/constraint/principle change, removed
roles, changed goal scope or removed goals conservatively cancel active Council
task families. This includes descendants and queued invitations. Cancellation
requests do not prove an external process stopped: existing lease/resource holds
remain until acknowledgement or explicit resolution under ADR-0014.

Existing Council runs retain their snapshot when governance merely loosens.
A retry or approval against a superseded revision is refused; the owner starts a
new Council. Ordinary room tasks do not silently become governed tasks.

## Boundaries and rollout

Git is definition authority; PostgreSQL stores immutable snapshots and operational
state. No upload endpoint can activate arbitrary JSON. The local validator only
checks a local directory and is not a sandbox against a hostile process rewriting
the checkout. It has no network, account or deployment effects.

Live GitHub App verification is a later acceptance gate. Development uses injectable
synthetic sources and tests; no credentials or public ingress are configured by
this implementation. See [setup](../governance.md) and
[verification](../verification/v0.3-development.md).
