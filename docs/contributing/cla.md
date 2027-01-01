# Contributor agreement gate

External contributions are currently blocked. The CLA recipient and agreement have not completed review, and no external signature is treated as verified. The gate does not substitute a checklist, GitHub account or comment for a signed agreement.

Only pull requests targeting `main` or `next` in `synauta/synauta` are eligible. Both branches use the same contributor policy.

The only current exemption is the recorded project owner's own contribution. The gate checks the immutable GitHub account ID and login for the PR author and every commit author, rejects unattributed authors and co-author trailers, and checks committers. GitHub's verified web-flow committer is allowed only as a platform committer, never as a substitute author. A pass states "Owner-only contribution verified; no external CLA signature claimed".

The complete PR commit list must be available (up to GitHub's 250-commit endpoint limit); missing/truncated attribution, lookup failures or a changed head fail closed. The PR-head SHA is rechecked before the result is reported.

## CI and merge enforcement

- `cla-preflight` tests and evaluates the policy on every PR with read-only permissions. It is not the trusted merge signal.
- `.github/workflows/cla.yml` runs after `Rooms checks` through `workflow_run`, or as a main-only manual recheck. It checks out the trusted default-branch revision, never the contributor's head, installs no PR dependencies, consumes no PR artifacts/caches and executes no PR code. This preserves GitHub's default restriction on `pull_request_target`.
- The trusted workflow reads PR/commit metadata and writes only the `CLA / contributor gate` status for the exact checked head. Its permissions are limited to repository/pull-request reads and commit-status writes.
- Missing PR association or an obsolete head leaves the required gate blocked. A maintainer can dispatch the trusted workflow from main with the PR number and exact head SHA; this rechecks the same policy and does not bypass it.
- GitHub can omit the PR association when rerunning CI after a PR has been merged. Validate automatic checks while the PR is open; use the main-only manual workflow with the original PR number and exact head SHA for a historical recheck.
- Required repository configuration: an active main-branch ruleset must require a PR and this status, with no bypass actors. Verify the effective repository rules before treating the gate as enforced; adding the workflow alone does not enable merge protection. A skipped/missing gate is not a passing external contribution.
- PR #18 bootstraps the new workflow: its read-only CI preflight and independent review must pass, then the reviewed checker reports its owner-only result before the required-status rule is enabled. After merging, dispatch the trusted workflow from main and verify the same result before any external contribution is accepted.

The policy is in `.github/cla-policy.json`. Changing a flag cannot enable signing: the checker rejects unsupported policy modes. Before accepting external contributions, approve the agreement and recipient, implement verified signature records and revocation/version handling, independently review the gate, then update the trusted policy through an owner-reviewed PR. Do not weaken the ruleset to accept an unsigned contribution.
