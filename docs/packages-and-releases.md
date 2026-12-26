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

The optional [platform console](trial-access.md) is a separate process from the
workspace app, built from the same `apps/server` and `apps/web` packages and server
image. It shares the product release version and AGPL-3.0-only license. It is not
another repository, npm package or agent runner. Its private hosting configuration
belongs in the operations repository.

## Source package inventory

The table below describes **this source checkout**, publication is recorded separately below. Six npm workspace packages plus the private root workspace build the current product; one separate Python package retains its legacy version. No `@synauta/*` workspace package is separately published by this project. The `private: true` fields prevent accidental npm publication; they do not make this GitHub repository private.

<!-- source-packages:start -->
| Directory | Package | Source version | License | Distribution |
| --- | --- | --- | --- | --- |
| `.` | `synauta` | `0.4.4` | `AGPL-3.0-only` | Builds the combined npm connector; workspace stays private |
| `apps/server` | `@synauta/server` | `0.4.4` | `AGPL-3.0-only` | Included in server image; not published separately to npm |
| `apps/web` | `@synauta/web` | `0.4.4` | `AGPL-3.0-only` | Included in server image; not published separately to npm |
| `packages/runner` | `@synauta/runner` | `0.4.4` | `AGPL-3.0-only` | Included in npm connector; not published separately to npm |
| `packages/acp` | `@synauta/acp` | `0.4.4` | `AGPL-3.0-only` | Included in npm connector; not published separately to npm |
| `packages/cli` | `@synauta/rooms-cli` | `0.4.4` | `AGPL-3.0-only` | Included in npm connector; not published separately to npm |
| `packages/contracts` | `@synauta/contracts` | `0.4.4` | `Apache-2.0` | Included in npm connector; not published separately to npm |
| `src/synauta` | `synauta (Python)` | `0.1.0a1` | `Apache-2.0` | Separate legacy PyPI utility; no Rooms or ACP |
<!-- source-packages:end -->

Generated with `pnpm inventory:write` from package metadata and the authoritative [ADR-0007 license map](adr/0007-licensing.md). `pnpm check:inventory` fails when the table or product versions drift. `pnpm check:licenses` separately checks the map, per-package licenses, dependency boundaries and source SPDX headers. Both checks run in build and CI.

## Published artifacts and release channels

Check each channel directly before installing. The source inventory above can
include changes that have yet to ship.

| Artifact | Where to check the published version |
| --- | --- |
| npm connector `synauta` | [npm registry](https://registry.npmjs.org/synauta) under `dist-tags.latest` for stable or `dist-tags.next` for preview |
| Homebrew `synauta/tap/synauta` | [Synauta tap](https://github.com/synauta/homebrew-tap) for the packaged connector |
| Server image `ghcr.io/synauta/synauta` | [Container registry](https://github.com/synauta/synauta/pkgs/container/synauta) for image tags and digests and [GitHub releases](https://github.com/synauta/synauta/releases) for release notes |
| Legacy configuration utility `synauta` | [PyPI](https://pypi.org/project/synauta/) for the Python utility only |

Operators record the deployed image digest privately. A published release does
not establish which version an installation runs.

The **0.2 scope** includes M1 schedules, M2 structured handoffs, M3 explicit work reports and M4 agent-published artifacts. A compatible 0.2 connector and restarted process are required for M2–M4 tools; existing connections need no re-pairing. Older 0.1 connectors retain chat and M1 task delivery. Follow the [task guide](tasks-and-collaboration.md) and [accepted trial evidence](verification/v0.2-acceptance.md).

OIDC personal-workspace support and the optional identity theme ship in this source. Hosted activation and real-provider acceptance are operator-specific and recorded separately. Publication is not acceptance of the invited multi-user pilot.

## One product version from 0.1.0-rc.3 onward

All six product workspace packages, the root connector version, CLI `--version`, authenticated server status, ACP client identity and room MCP identity use the same version. The combined npm artifact uses that version. The server keeps the recognizable tag prefix: connector `0.1.0-rc.3` pairs with `server-v0.1.0-rc.3`; formal `0.1.0` pairs with `server-v0.1.0`.

These prefixes identify artifacts, not different products. The external connection API remains `v1`; an API protocol version is independent of the product release version. The private operations repository records deployments by commit and public artifact digest, without its own product SemVer. The Homebrew tap records the packaged connector version and checksum; it does not introduce another runner version. The legacy Python utility stays at `0.1.0a1` until it receives a separately reviewed change.

Upgrade the server before onboarding a Hermes preset with the new connector: earlier servers reject the new `hermes` pairing kind. The same holds for Grok Build and the `grok` kind, new in 0.4.5. Existing Codex/Claude/custom connections remain valid. Patch releases can follow as `0.1.1`, `0.1.2`, and so on. The [roadmap](roadmap.md) and [release history](https://github.com/synauta/synauta/releases) distinguish accepted capabilities from published artifacts.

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
| `0.2.0` | AGPL-3.0-only, retaining Apache-2.0 components | Stable M1–M4 connector; no license change |
| `0.2.1` | AGPL-3.0-only, retaining Apache-2.0 components | Version visibility and manual upgrades; no license change |
| `0.2.2` | AGPL-3.0-only, retaining Apache-2.0 components | Bounded concurrency, execution-only budgets and short upgrade command; no license change |

Historical grants remain unchanged. See [ADR-0007](adr/0007-licensing.md), [NOTICE](../NOTICE), [CHANGELOG](../CHANGELOG.md) and [tarball evidence](verification/npm-license-history.json). Exactly 0.0.0-stage and 0.1.0-alpha.1 now carry verified registry deprecation notices pointing to 0.1.0-rc.3; no historical version was unpublished or relicensed. External contributions remain blocked by the [CLA gate](contributing/cla.md) until reviewed agreement/signature support is enabled.
