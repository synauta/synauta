# ADR-0007: Package licensing and contribution boundary

Status: the Rev 2 license split is accepted. The owner confirmed the package mapping on 2026-12-02 and authorized merging PR #18 after the release-notice and CLA-gate preparation. External-contribution agreement review remains pending.

The server, web interface, runner and built-in adapters use AGPL version 3. Independently usable adapter SDK and protocol integration packages use Apache-2.0. The private hosted-operations repository remains proprietary and is outside this public package inventory. Source licensing does not grant additional trademark rights; existing brand and third-party font notices remain separate.

`AGPL-3.0-only` is the precise SPDX identifier used here for AGPL version 3, without adding an unrequested later-version option. See the [SPDX definition](https://spdx.org/licenses/AGPL-3.0-only.html) and the unmodified [GNU license text](https://www.gnu.org/licenses/agpl-3.0.txt). Apache components retain the [Apache-2.0 text](https://www.apache.org/licenses/LICENSE-2.0.txt).

## Package-to-license map

This marked table is the single machine-readable source of truth for first-party package licensing. `pnpm check:licenses` reads it directly; there is no separately maintained mapping file. Every added npm workspace package must appear here.

<!-- package-licenses:start -->
| Directory | Package | SPDX license | Scope |
| --- | --- | --- | --- |
| `.` | `synauta` | `AGPL-3.0-only` | Private workspace and generated combined npm connector; includes runner and ACP implementation. |
| `apps/server` | `@synauta/server` | `AGPL-3.0-only` | HTTP service, persistence, authentication and coordination. |
| `apps/web` | `@synauta/web` | `AGPL-3.0-only` | Product web interface. |
| `packages/runner` | `@synauta/runner` | `AGPL-3.0-only` | Connection lifecycle, work claims, heartbeats and result delivery. |
| `packages/acp` | `@synauta/acp` | `AGPL-3.0-only` | Built-in ACP integration, pairing and execution through user-selected agents; depends on runner. |
| `packages/cli` | `@synauta/rooms-cli` | `AGPL-3.0-only` | Product CLI; imports runner and built-in ACP integration. |
| `packages/contracts` | `@synauta/contracts` | `Apache-2.0` | Independently usable schemas, protocol types and adapter interface; no runner/server implementation. |
| `src/synauta` | `synauta (Python)` | `Apache-2.0` | Legacy Python configuration initializer and validator; metadata in root pyproject.toml. |
<!-- package-licenses:end -->

The npm connector bundles compiled code from `packages/contracts`, `packages/runner`, `packages/acp` and `packages/cli`, plus `js/cli.mjs`, `js/legacy-cli.mjs` and `js/index.mjs`. It does not bundle server/web implementation or vendor agent SDKs. Because it includes runner and built-in integration code, its overall license is AGPL-3.0-only. Protocol and legacy files retain their separate Apache-2.0 notices inside that distribution. Calling the artifact a client or connector does not change its actual contents.

## File-level boundaries and notices

The separate public [synauta/homebrew-tap](https://github.com/synauta/homebrew-tap) repository uses AGPL-3.0-only for its formula and tooling. It distributes the existing npm connector with its original license texts and Apache-2.0 component notices intact. It is a packaging repository, not another workspace package, so it has no row in the machine-checked source-package table above and introduces no product license change.

Package-owned source and tests use the corresponding package SPDX identifier. Repository tooling, deployment configuration and new product code default to the root AGPL-3.0-only license. These retained standalone configuration files are explicit exceptions:

<!-- source-license-overrides:start -->
| Path | SPDX license | Purpose |
| --- | --- | --- |
| `js/index.mjs` | `Apache-2.0` | Legacy configuration library. |
| `js/legacy-cli.mjs` | `Apache-2.0` | Legacy configuration commands. |
| `tests/config.test.mjs` | `Apache-2.0` | Legacy JavaScript tests. |
| `tests/test_config.py` | `Apache-2.0` | Legacy Python tests. |
| `pyproject.toml` | `Apache-2.0` | Legacy Python package metadata. |
<!-- source-license-overrides:end -->

All comment-capable first-party source files carry SPDX headers, including TypeScript, JavaScript, Python, CSS, HTML, shell, YAML, TOML and Dockerfile. Existing SQL migrations use adjacent `.sql.license` SPDX sidecars so that applied migration bytes and hashes are not rewritten. JSON schema snapshots, lockfiles and other generated data are not comment-capable source. Brand images, fonts and third-party notices are not relicensed by this change.

Each package has its own complete `LICENSE` and provenance `NOTICE`. Canonical license texts live in `LICENSES/`; CI checks their hashes and compares each package copy byte-for-byte. The combined artifact carries both texts, per-runtime-package licenses/notices and a source-revision link. The Python build explicitly includes `src/synauta/LICENSE` instead of the root AGPL text.

Source already distributed through `cfb8803757cdc5fd586004508103fe61cd07b816` was published under Apache-2.0. Those historical grants and notices remain unchanged. SPDX changes in subsequent revisions do not retroactively replace previously distributed licenses. `NOTICE` records that boundary; newly AGPL-covered historical files also carry a change notice.

## Published npm history

Verified through 2026-12-04 using the version-specific public registry metadata and SHA-512-verified tarballs, without installing or executing them. The initial audit covered the placeholder and alpha; the later audit also verified the published rc.1, rc.2, rc.3, stable 0.1.0 trial 0.2.0-rc.1 and stable 0.2.0 connector tarballs. Historical releases are immutable and are not rewritten by this change.

| Published npm version | Version metadata / packed manifest | Packed license text | Result |
| --- | --- | --- | --- |
| `synauta@0.0.0-stage` | No `license` field in either | No `LICENSE`; only placeholder README and package.json | License not declared. Do not label this historical placeholder Apache-2.0 retroactively. |
| `synauta@0.1.0-alpha.1` | `Apache-2.0` in both | Complete Apache-2.0 `LICENSE` | Remains Apache-2.0; configuration utilities only. |
| `synauta@0.1.0-rc.1` | `AGPL-3.0-only` in both | AGPL root license; Apache text and component notices retained | Published combined connector. |
| `synauta@0.1.0-rc.2` | `AGPL-3.0-only` in both | AGPL root license; Apache text and component notices retained | Published connector with Node 26 support. |
| `synauta@0.1.0-rc.3` | `AGPL-3.0-only` in both | AGPL root license; Apache text and component notices retained | Published Hermes connector with unified product versions. |
| `synauta@0.1.0` | `AGPL-3.0-only` in both | AGPL root license; Apache text and component notices retained | Published stable connector; no license change. |
| `synauta@0.2.0-rc.1` | `AGPL-3.0-only` in both | AGPL root license; Apache text and component notices retained | Published M1–M4 trial connector on next; no license change. |
| `synauta@0.2.0` | `AGPL-3.0-only` in both | AGPL root license; Apache text and component notices retained | Published stable M1–M4 connector on latest; no license change. |

The `npm view synauta@0.0.0-stage license` convenience query reported Apache-2.0, but the [version-specific endpoint](https://registry.npmjs.org/synauta/0.0.0-stage) and its packed manifest have no license field. The table records the actual historical artifact, not inherited registry display metadata. The alpha metadata is [here](https://registry.npmjs.org/synauta/0.1.0-alpha.1). Audit URLs, tarball integrities and license-file hashes are retained in [npm license evidence](../verification/npm-license-history.json).

The registry `latest` tag points to `synauta@0.2.0` and `next` points to `synauta@0.2.0-rc.1` in the 2026-12-04 snapshot. This release retains the confirmed license mapping. See the [product inventory](../packages-and-releases.md) for source versions, publication states and artifact boundaries.

## Enforcement and release decisions

`pnpm check:licenses` fails for missing/extra package rows, mismatched package names or SPDX fields, missing/changed license texts, inconsistent Python metadata, missing/wrong source headers and SQL sidecars, or Apache workspace packages depending on AGPL workspace implementations. The normal build, PR CI, container publication and Python distribution build invoke the check. The clean-install package test checks the actual packed metadata and license files; negative tests exercise policy failures without changing the repository.

The owner confirmed this table and authorized publication of the connector after the remaining release preparation and npm login. Workspace and generated artifact manifests remain private until the explicit release-packaging step. No package is automatically published by the license check.

External contributions require an approved Contributor License Agreement granting the designated recipient the required commercial relicensing rights. Select the recipient and have the agreement reviewed before enabling external signing or accepting contributions under it. This change does not invent a recipient, enable signing or claim agreement review is complete. The current owner-authored license migration is separate from that future external-contribution gate. The CI CLA gate blocks external PR authors, commit authors and co-authors while agreement review is pending; it never reports an external signature as complete. See [CLA gate](../contributing/cla.md).

Do not introduce hard-coded hosted endpoints or deployment barriers as a substitute for licensing. Public single-owner installations must remain technically usable.

## Open questions

- When v0.2 introduces guest agents, reassess whether `@synauta/runner` and `@synauta/acp` should move to Apache-2.0. Review their actual implementation boundaries, independent integration needs and dependency graph before deciding. This is a future evaluation, not a license change or approval for v0.2.
