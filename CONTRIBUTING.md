# Contributing

Read the [public specification](docs/specs/rooms-v0.1.md), [ADRs](docs/adr/) and [public repository policy](docs/public-repository-policy.md). Work on one milestone at a time. Settled architecture changes require a new ADR approved by the owner. Keep code, comments, documentation and review text in English.

Use Node 24.22.1 and pnpm 10.33.2 for reproducible development builds. The distributed connector also supports Node 26.x; CI exercises the 26.0.0 minimum and a current 26.x release, including clean installs and ACP transport fixtures. Install with `pnpm install --frozen-lockfile`. Run `pnpm typecheck`, `pnpm lint`, `pnpm test`, the Python legacy tests, and `pnpm test:db` against a dedicated PostgreSQL database before opening a PR. Database tests require `TEST_DATABASE_URL` with a database name starting with `synauta_test` and refuse an ordinary application database.

Generate migrations with `pnpm db:generate`; review and commit SQL and Drizzle metadata. Never use schema push against a deployment. Record validation and known limitations in the milestone verification document. Do not suppress failing tests or use TypeScript `any` without an explicit explanation.

Every PR must receive review from a different model than the implementation model. Record that review and resolve substantive findings. Passing local checks does not substitute for CI. Merge, tagging and publishing are distinct owner decisions; do not publish unfinished milestones.

The existing npm and PyPI configuration alphas remain available. Workspace packages are private to prevent accidental publication; starting with the 0.1.0-rc.3 candidate, all current product packages and runtime identities share one release version. See [the inventory](docs/packages-and-releases.md). After a version change, update the runtime constants and connector shrinkwrap, run `pnpm inventory:write`, and keep the dated published-artifact snapshot distinct from the next candidate. The legacy Python utility keeps its separate version.

Synauta integrates users' existing agents while preserving their capabilities and permissions. Do not add Synauta-owned model clients, replacement-agent launchers, external credential readers or mandatory repository access. Fresh room conversations are allowed; old-chat attachment is not required. Evaluate ACP adapters by their behavior, not solely by whether they use an SDK or start a process. See [ADR-0008](docs/adr/0008-external-agent-ownership.md) and its clarification in [ADR-0009](docs/adr/0009-agent-identity-and-room-context.md).

External contributions are currently blocked by the [CLA gate](docs/contributing/cla.md) while the agreement and signature-verification process are pending. An owner-only pass does not represent a signed external CLA. Do not accept external contributions or enable signing before that gate is ready.

## Local workspace hygiene

Use the canonical product checkout for sequential work and switch branches there. Do not create a new sibling checkout for every PR. If genuinely concurrent work requires an isolated worktree, keep it in an agreed development-worktree location and retire it when work is integrated. Before removing or moving one, check uncommitted files, ignored local state, active processes and runtime references; preserve required backups and configuration outside Git.

## Database snapshots

`apps/server/migrations/meta` must hold exactly one snapshot (`NNNN_snapshot.json`) plus `_journal.json`. The snapshot file name must match the highest index in `_journal.json`. After running `pnpm db:generate`, delete any older snapshots so that only the newest remains; `pnpm lint` will fail otherwise.

## Counting lines

Run `pnpm count:lines` (optionally with a ref, e.g. `pnpm count:lines v0.4.5`) to see product, test, docs and script line counts and the difference from a reference ref. Product code is `apps/*/src` and `packages/*/src` (including the broker source); tests are `apps/*/test` and `packages/*/test`; docs are `docs/`; scripts are `scripts/`. Generated files are excluded.
