# npm connector release procedure

The owner confirmed the ADR-0007 map and authorized 0.1.0-rc.1 publication after PR #18's release notices and contribution gate are ready. This is the first AGPL-3.0-only combined npm connector. The workspace itself stays private.

## Recorded preflight

On 2026-12-02 the registry exposed exactly 0.0.0-stage and 0.1.0-alpha.1, with both `latest` and `alpha` pointing to 0.1.0-alpha.1. SemVer comparison confirmed `0.1.0-rc.1 > 0.1.0-alpha.1`. Re-read versions and dist-tags immediately before publishing; do not overwrite or silently substitute an existing version.

## Publish and verify

1. Confirm the reviewed PR is merged, required CI passes, and the CLA gate/ruleset is active. Build from the clean merged revision with pinned Node/pnpm.
2. Build the allowlisted connector artifact and inspect its README, CHANGELOG, NOTICE, per-runtime licenses, SOURCE revision, dependency shrinkwrap and version. Run the clean-install package check. Keep all repository manifests private.
3. Complete a fresh `npm login` only when ready. Verify the authenticated account with `npm whoami`; never put credentials or OTP values in this repository.
4. For the owner-approved release artifact only, change its generated package.json `private` field to false and repack with scripts disabled. This is an explicit publication step, not a change to the workspace's private manifests. Record the final tarball integrity.
5. Publish that exact tarball with `npm publish TARBALL --access public --tag latest --ignore-scripts`. Keep the explicit tag even though the generated publishConfig also says latest.
6. Read the registry version's license, tarball integrity and dist-tags. Require `latest === 0.1.0-rc.1`; if necessary, set it with `npm dist-tag add synauta@0.1.0-rc.1 latest` and verify again. Perform a fresh installation from the registry and check the installed CLI and license notices.
7. Only after the new version and latest install are verified, deprecate the two exact old versions using the commands below. Read each version's `deprecated` field back and verify the message and latest target. Do not use a wildcard range, unpublish history or alter the old artifacts' licenses.

```bash
npm deprecate synauta@0.0.0-stage "Temporary placeholder; upgrade to synauta@0.1.0-rc.1. The new connector uses AGPL-3.0-only; review its CHANGELOG and NOTICE."
npm deprecate synauta@0.1.0-alpha.1 "Legacy configuration alpha; upgrade to synauta@0.1.0-rc.1. The new connector uses AGPL-3.0-only; this historical version remains Apache-2.0. Review CHANGELOG and NOTICE."
```

The alpha tag may continue to identify its historical alpha; the default latest tag must identify the new connector. A successful publish does not imply that tag verification or either deprecation succeeded. Report each operation separately and resume any unfinished step after authentication, rather than claiming completion early.
