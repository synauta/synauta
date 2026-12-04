# npm connector release procedure

Use the reviewed source version for every release. The [product inventory](packages-and-releases.md) records published artifacts separately from candidate source. The first AGPL-3.0-only combined connector was 0.1.0-rc.1; current publication state is tracked in the dated [stable release record](verification/v0.2.0-release.md). The stable connector retains the confirmed ADR-0007 licenses.

## Publish and verify

1. Confirm the owner-approved PR is merged, required CI and independent model review pass, and the CLA gate is active. Build from the clean reviewed revision with pinned Node/pnpm.
2. Read the source version, registry versions and dist-tags immediately before publishing. The new version must be greater under SemVer than the current published connector. Refuse an existing version; do not rewrite historical packages.
3. Run `pnpm check:licenses`, `pnpm check:inventory`, the release checks, `pnpm package:runner .local/npm-candidate` and `pnpm test:package`. Inspect README, CHANGELOG, NOTICE, per-runtime licenses, SOURCE revision and shrinkwrap. All workspace manifests stay private.
4. Complete `npm login` when ready and verify the account with `npm whoami`. For the explicitly approved generated artifact only, change `private` to false and repack with scripts disabled. Record the exact tarball integrity. Do not put credentials or OTP values in the repository.
5. Publish that tarball with `npm publish TARBALL --access public --tag latest --ignore-scripts`. Verify the version-specific registry license, integrity and `latest` tag against the reviewed artifact. A successful publish alone does not prove the correct tag.
6. Install the exact registry version in a clean prefix, check its CLI version and license notices, and exercise synthetic ACP/transport checks. Record results against the source revision and tarball integrity.
7. After the new release is verified, complete any pending deprecation of exactly `synauta@0.0.0-stage` and `synauta@0.1.0-alpha.1`. Each message must name the actual new published version, explain the AGPL-3.0-only connector transition and preserve the alpha's historical Apache-2.0 grant. Read both `deprecated` fields back. Never use a wildcard or unpublish history.

The historical `alpha` tag may continue identifying its alpha. The default `latest` must identify the current connector. Deprecation may require separate npm account verification; record it as pending if unfinished. Do not republish an already published artifact to finish a tag or deprecation step.

## Prerelease trial tags

For the complete 0.2.0-rc.1 trial, publish the reviewed exact tarball with `--tag next`, not `latest`. Verify both `next` and `latest` afterward: `next` should select the candidate, while `latest` remains the owner-accepted stable release. Only advance `latest` as part of a separately authorized stable release. Do not repeat completed historical deprecations for every prerelease.

## Server and acceptance coordination

Starting with 0.1.0-rc.3, build the server tag as `server-v` plus the same source version. Publish from the reviewed mainline commit. Upgrade the server before onboarding a Hermes-kind registration, then give the owner the exact released connector version and pairing instructions. Publication, deployment and the owner's real Hermes acceptance are separate evidence.

The owner-accepted 0.1.0 release completed these steps; see the [v0.1 ledger](verification/v0.1.md). For subsequent reviewed releases, update every current product manifest/runtime identity/shrinkwrap, regenerate the public inventory, and publish matching npm/server artifacts through this procedure. Do not change the legacy Python package version or existing licenses as a side effect.

## Build and release metadata

Every product build embeds its version, source commit and UTC build time. The container workflow passes the commit and time as build arguments; source builds obtain the commit from Git. An unavailable commit is explicitly `unknown`, and local modifications are marked as development. Release from a clean reviewed commit and verify the public `/version` against the image tag and OCI revision. Every GitHub Release must link [docs/upgrading.md](https://github.com/synauta/synauta/blob/main/docs/upgrading.md) and include its component-specific manual upgrade/restart instructions. Do not publish a dirty or unknown-commit build.

Create the GitHub Release last: first publish and verify the npm artifact and
immutable multi-platform image, update the tap from the verified npm tarball,
and complete the approved hosted deployment checks. The server's release
checker reads GitHub Releases; publishing release notes early would advertise
an upgrade whose artifacts or rollout are not ready. Creating the reviewed Git
tag before building artifacts does not require creating a GitHub Release.
