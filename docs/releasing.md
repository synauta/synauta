# Releasing

## Compatibility promise

Upgrading must never ask anyone to pair an agent or sign in again. A release
keeps these unchanged:

- **Connection credentials.** A connector paired with an earlier release keeps
  working with a newer server. Revoking a connection is the only way to end it.
- **The runner protocol and `/v1` API.** Routes, fields and runner features are
  only added. A connector advertises the features it supports; the server sends
  new work shapes only to connectors that advertise them, and a newer connector
  falls back when an older server rejects a feature. A change that cannot be
  additive needs a new protocol version served next to the old one.
- **The database.** The server applies migrations when it starts. A migration
  never drops data a previous version wrote.
- **Browser sign-ins.** They survive restarts and upgrades. Only changing the
  owner key ends them.

Upgrade order stays the same: server first, then connectors.

## Steps

1. On a branch, set the version in `package.json` (and the workspace manifests
   and inventory that `pnpm check:inventory` compares), and give
   `CHANGELOG.md` a dated `## X.Y.Z — YYYY-MM-DD` heading. Merge to `main` once
   CI passes.
2. Rehearse on a trial server (`pnpm next:deploy`, see
   [candidate builds](candidate-builds.md)) with a copy of production data
   when the release changes the database.
3. Tag the merged commit and push the tag:

   ```bash
   git tag vX.Y.Z && git push origin vX.Y.Z
   ```

4. Approve the `npm-release` and `container-release` environments when the
   **Release** workflow asks.

The workflow then checks the tag against `package.json`, `main` and the
changelog, runs the checks, and publishes:

| Channel | What | Tag |
| --- | --- | --- |
| npm `synauta` | the connector and CLI, with provenance | `latest`, or `next` for `-rc.N` |
| `ghcr.io/synauta/synauta:X.Y.Z` | the server image, amd64 and arm64 | also `latest` for a stable release |
| GitHub Release `vX.Y.Z` | notes from `CHANGELOG.md` | marked prerelease for `-rc.N` |

The GitHub Release comes last because servers read it to announce updates.
npm publishing uses [trusted publishing](https://docs.npmjs.com/trusted-publishers):
the repository holds no npm token.

Homebrew is not part of each release. Once a release has proven stable, update
the [tap](https://github.com/synauta/homebrew-tap) from the published npm
version.

Releases up to 0.2.2 used `server-vX.Y.Z` tags; their tags, images and packages
are unchanged.

## One-time setup

- On npmjs.com, add a trusted publisher to the `synauta` package: repository
  `synauta/synauta`, workflow `release.yml`, environment `npm-release`.
- In the repository settings, create the `npm-release` and `container-release`
  environments with the maintainers as required reviewers.
