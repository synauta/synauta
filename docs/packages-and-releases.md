# Repositories, packages and releases

Synauta has one public product repository, [synauta/synauta](https://github.com/synauta/synauta). The server, web interface, connection client and runner are built here. **Runner is a component, not another repository or another agent.** It transports work between a Synauta server and the agents you already operate.

[synauta/homebrew-tap](https://github.com/synauta/homebrew-tap) is a second public repository for Homebrew packaging and installation checks. It installs the existing npm connector; it adds no product implementation or separately versioned runner. It is independent, with its own history. The personal [jessysw/homebrew-tap](https://github.com/jessysw/homebrew-tap) retains Contitext and can host other projects.

The hosted service also uses a separate private operations repository for deployment configuration and runbooks: three Synauta repositories in total, two public and one private. The operations repository contains no alternative product implementation, is not an installable package and is not required for self-hosting. Its contents are proprietary, not covered by the public product license. Real host topology belongs there; credentials, conversations, databases, backups and attachment bytes belong in none of these repositories. Local development worktrees are additional checkouts, not additional products or repositories.

## What users install

| Artifact | Purpose | Source | License |
| --- | --- | --- | --- |
| npm `synauta` | Connector on the computer where existing agents run; includes CLI, runner, ACP integration and contracts | This repository | AGPL-3.0-only, with retained Apache-2.0 components in NOTICE |
| Homebrew `synauta/tap/synauta` | Installs the stable npm connector with a Homebrew-managed Node runtime | `synauta/homebrew-tap`; product code from this repository | Formula/tooling AGPL-3.0-only; installed connector retains its licenses and notices |
| `ghcr.io/synauta/synauta` | Self-hosted HTTP service and web interface; uses PostgreSQL | This repository | AGPL-3.0-only, with retained component notices |
| PyPI `synauta` | Legacy project configuration initializer/validator only | `src/synauta` in this repository | Apache-2.0 |
| Browser interface | Served by the server; no separate desktop client installation | `apps/web` in this repository | AGPL-3.0-only |

For agent connections, install the connector through **npm or Homebrew**, choosing one installation method for the `synauta` command. `pip install synauta` does not install Rooms, the runner or ACP. Both historical CLIs use the command name `synauta`; if both are installed, check which executable your shell resolves. Your existing Codex, Claude Code, Hermes and their ACP entry points are separate upstream software, with their own versions, licenses, configuration and accounts. Synauta does not bundle or relicense them.

## Repository and component map

| Repository or component | What belongs here | Release and license boundary |
| --- | --- | --- |
| Public `synauta/synauta` | Product source, generic setup/deployment tools, tests and English documentation | One product release; package licenses are listed below and enforced by ADR-0007 |
| Public `synauta/homebrew-tap` | Homebrew formula, installation CI and packaging instructions | Formula/tooling AGPL-3.0-only; tracks the packaged stable connector version, with no independent product SemVer |
| Private hosted operations repository | Site-specific configuration and deployment/backup runbooks | Records the public release, immutable image digest and Git revision; no independent product package or public license grant |
| Runner and ACP | `packages/runner` and `packages/acp` inside the public repository | Included in the combined npm connector; AGPL-3.0-only |
| Contracts | `packages/contracts` inside the public repository | Apache-2.0; included with retained notices in npm and server artifacts |

Runtime credentials, external-agent configuration, private conversation data, databases, backups and attachment files are excluded from all three repositories. The public repositories document portable configuration; real operator paths, hostnames and deployment records stay private. Local worktrees do not create additional repositories or package versions.

## Source package inventory

The table below describes **this source checkout**, publication is recorded separately below. Six npm workspace packages plus the private root workspace build the current product; one separate Python package retains its legacy version. No `@synauta/*` workspace package is separately published by this project. The `private: true` fields prevent accidental npm publication; they do not make this GitHub repository private.

<!-- source-packages:start -->
| Directory | Package | Source version | License | Distribution |
| --- | --- | --- | --- | --- |
| `.` | `synauta` | `0.2.0-rc.4` | `AGPL-3.0-only` | Builds the combined npm connector; workspace stays private |
| `apps/server` | `@synauta/server` | `0.2.0-rc.4` | `AGPL-3.0-only` | Included in server image; not published separately to npm |
| `apps/web` | `@synauta/web` | `0.2.0-rc.4` | `AGPL-3.0-only` | Included in server image; not published separately to npm |
| `packages/runner` | `@synauta/runner` | `0.2.0-rc.4` | `AGPL-3.0-only` | Included in npm connector; not published separately to npm |
| `packages/acp` | `@synauta/acp` | `0.2.0-rc.4` | `AGPL-3.0-only` | Included in npm connector; not published separately to npm |
| `packages/cli` | `@synauta/rooms-cli` | `0.2.0-rc.4` | `AGPL-3.0-only` | Included in npm connector; not published separately to npm |
| `packages/contracts` | `@synauta/contracts` | `0.2.0-rc.4` | `Apache-2.0` | Included in npm connector; not published separately to npm |
| `src/synauta` | `synauta (Python)` | `0.1.0a1` | `Apache-2.0` | Separate legacy PyPI utility; no Rooms or ACP |
<!-- source-packages:end -->

Generated with `pnpm inventory:write` from package metadata and the authoritative [ADR-0007 license map](adr/0007-licensing.md). `pnpm check:inventory` fails when the table or product versions drift. `pnpm check:licenses` separately checks the map, per-package licenses, dependency boundaries and source SPDX headers. Both checks run in build and CI. There is no license change in the complete v0.2 trial candidate.

The source checkout now targets **0.2.0-rc.4** for the task participant selector layout repair, following the rc.3 live recovery and multi-recipient update. This does not publish a new npm connector. Direct scheduled delivery remains compatible with existing v1 connectors; the published 0.2.0-rc.1 connector remains compatible with M2–M4. No additional connector update is required for these server changes. The registry snapshot below remains a historical publication record until release verification is updated.

## Published artifacts and trial release

The published trial is **0.2.0-rc.1** across the server, web, CLI, runner, ACP and contracts. npm `next` selects this trial; stable `latest` stays at 0.1.0 until formal acceptance. This snapshot predates the account-experience server update. See [release verification](verification/v0.2.0-rc.1-release.md).

Registry and GitHub snapshot checked on **2026-12-03**. This is a dated record; check the linked registry/release before installation.

| Artifact | Last verified published version | Status |
| --- | --- | --- |
| npm connector | `0.2.0-rc.1` (`next`); `0.1.0` (`latest`) | Trial and stable channels; both support Node 24.22.1+ in 24.x and Node 26.x |
| Homebrew `synauta/tap/synauta` | `0.1.0` | Stable npm connector packaged by the independent project tap; updates use reviewed PRs, not automatic promotion from npm `next` |
| Server image / GitHub release | `server-v0.2.0-rc.1` | Published M1–M4 trial; hosted activation verified. Stable `server-v0.1.0` remains available |
| PyPI configuration utility | `0.1.0a1` | Published legacy alpha; not the current connector |
| Stable release | `0.1.0` | Owner accepted the scope; npm/server publication, clean installation and hosted preservation verified. See [release evidence](verification/v0.1.0-release.md) |

Sources: [npm registry](https://registry.npmjs.org/synauta), [GitHub releases](https://github.com/synauta/synauta/releases), [PyPI](https://pypi.org/project/synauta/). Operators record the actually deployed image digest privately; a published release is not proof that every installation has upgraded.

The **0.2.0-rc.1 trial** includes M1 schedules, M2 structured handoffs, M3 explicit work reports and M4 agent-published artifacts. Its matching connector is required for M2–M4 tools: install `npm install -g synauta@0.2.0-rc.1`, then restart the existing connection without re-pairing. Older 0.1 connectors retain chat and M1 task delivery. Follow the [combined trial guide](tasks-and-collaboration.md); owner real-agent acceptance is still pending.

OIDC personal-workspace support and the optional identity theme ship in this source. Hosted activation and real-provider acceptance are operator-specific and recorded separately. Publication is not acceptance of the invited multi-user pilot.

## One product version from 0.1.0-rc.3 onward

All six product workspace packages, the root connector version, CLI `--version`, authenticated server status, ACP client identity and room MCP identity use the same version. The combined npm artifact uses that version. The server keeps the recognizable tag prefix: connector `0.1.0-rc.3` pairs with `server-v0.1.0-rc.3`; formal `0.1.0` pairs with `server-v0.1.0`.

These prefixes identify artifacts, not different products. The external connection API remains `v1`; an API protocol version is independent of the product release version. The private operations repository records deployments by commit and public artifact digest, without its own product SemVer. The Homebrew tap records the packaged connector version and checksum; it does not introduce another runner version. The legacy Python utility stays at `0.1.0a1` until it receives a separately reviewed change.

Upgrade the server before onboarding a Hermes preset with the new connector: earlier servers reject the new `hermes` pairing kind. Existing Codex/Claude/custom connections remain valid. Patch releases can follow as `0.1.1`, `0.1.2`, and so on. The [v0.2 roadmap](roadmap.md) separates the M1 trial from M2–M4; the alpha is not a completed 0.2 release.

## Historical npm licensing

| Version | License in the published artifact | Contents |
| --- | --- | --- |
| `0.0.0-stage` | No declared license or license file | Placeholder |
| `0.1.0-alpha.1` | Apache-2.0 | Configuration utilities |
| `0.1.0-rc.1` | AGPL-3.0-only, retaining Apache-2.0 components | First combined room/ACP connector |
| `0.1.0-rc.2` | AGPL-3.0-only, retaining Apache-2.0 components | Node 26 and improved onboarding |
| `0.1.0-rc.3` | AGPL-3.0-only, retaining Apache-2.0 components | Hermes preset and unified product version |
| `0.1.0` | AGPL-3.0-only, retaining Apache-2.0 components | Stable release of the accepted v0.1 scope |
| `0.2.0-rc.1` | AGPL-3.0-only, retaining Apache-2.0 components | M1–M4 trial connector; no license change |

Historical grants remain unchanged. See [ADR-0007](adr/0007-licensing.md), [NOTICE](../NOTICE), [CHANGELOG](../CHANGELOG.md) and [tarball evidence](verification/npm-license-history.json). Exactly 0.0.0-stage and 0.1.0-alpha.1 now carry verified registry deprecation notices pointing to 0.1.0-rc.3; no historical version was unpublished or relicensed. External contributions remain blocked by the [CLA gate](contributing/cla.md) until reviewed agreement/signature support is enabled.
