# Package license alignment verification

Date: 2026-12-02.

## Scope

ADR-0007 now contains the package license map and retained file-level exceptions. The root combined connector, server, web, runner, built-in ACP integration and product CLI use AGPL-3.0-only. The independently usable contracts package and legacy configuration utilities remain Apache-2.0. The owner requested confirmation of this table before publication; this document records preparation, not approval or a release.

Manifest SPDX identifiers, complete per-package license texts and source headers match the table. Applied SQL files are unchanged; adjacent SPDX sidecars identify their licensing. Historical source notices are retained. The npm generator preserves both license texts, per-runtime notices and an exact source-revision link. A dirty working-tree package is explicitly marked unpublished.

The Python build uses its own Apache license and a narrowed source/test inventory. Its wheel and source distribution contain no product JavaScript/TypeScript files or AGPL Python source. CI now verifies actual Python archives, not just the pyproject field.

The historical npm inventory consists of `0.0.0-stage` (no declared license or license file) and `0.1.0-alpha.1` (Apache-2.0 in version metadata, packed manifest and full text). Tarball SHA-512 values were verified before inspecting members without installing or executing them. See `npm-license-history.json`. Previously published versions are unchanged.

## Validation

- Node.js 24.22.1 and repository-pinned pnpm 10.33.2; frozen lockfile install passed.
- Typecheck/build, lint, public-content and implementation-boundary checks passed.
- 56 unit tests, 49 existing Node tests, 13 license-policy tests and 8 Python tests passed.
- 58 database tests passed against a dedicated disposable PostgreSQL database.
- Clean-prefix npm package installation passed: deterministic tarballs, installed AGPL/Apache license texts, CLI, ACP handshake and synthetic external transport.
- Python wheel and sdist built, passed Twine validation and passed metadata/text/source inventory inspection.
- Policy failures tested include changed package license, newly added/unmapped package, removed table row, missing/modified license text, wrong/missing source header, missing SQL sidecar, Python license-file leakage stale connector shrinkwrap metadata and an Apache package importing the AGPL runner. Source archives without Git metadata remain checkable.
- No real model calls, deployment, agent reconfiguration, external-contribution signing or package publication occurred.

GPT-6.1 Sol independently reviewed the changes. Two findings were fixed: broad Python sdist test inclusion and an installer-generated dependency-build placeholder. The reviewer reran the license checker, all 13 policy tests, Python archive checks and whitespace checks, then reported no remaining substantive findings. This was a technical consistency review, not a legal certification. Remote CI results are recorded on the pull request.

## Remaining owner step

Confirm the ADR package map before merge/publication. Workspace and generated npm manifests remain private. Then rebuild the approved clean revision, renew npm CLI authentication, publish the authorized connector prerelease and verify the installed registry artifact. This migration does not authorize deployment of a new server release. The external CLA recipient and agreement review remain pending for future external contributions.
