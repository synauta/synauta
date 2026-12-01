# Synauta runner package

This development artifact installs the Synauta runner and room CLI. Native repository agents currently require macOS; Linux model-only runners are covered by installation tests; Windows has not been validated. Use Node.js 24.22.1 or later in the 24.x line.

The runner connects outbound, uses a private per-runner credential and exposes only the repository explicitly bound by its owner. It does not install a server or change existing agent credentials. Existing `synauta init` and `synauta validate` configuration commands remain available.

## Building and verifying a candidate

From a clean source checkout, run `pnpm install --frozen-lockfile`, then `pnpm package:runner .local/npm-candidate`. The output directory must not already exist. `pnpm test:package` builds two candidates, compares their digests, installs one into a disposable clean prefix, and checks the actual npm binary, loopback model execution, repository tools and native runtime imports. The package includes an npm shrinkwrap pinning the registry URLs and integrity of its transitive dependencies. No credentials or development state are included.

The check runs on Linux and macOS in CI. It does not contact real model providers. Rebuild the candidate after changing source; do not publish a stale local artifact.

## Local artifact installation

A reviewed package can be installed into an isolated prefix before publication:

```sh
npm install --prefix ./runner-install ./synauta-0.1.0-rc.1.tgz
./runner-install/node_modules/.bin/synauta --version
./runner-install/node_modules/.bin/synauta runner --check --config ./private/runner.json
./runner-install/node_modules/.bin/synauta runner --config ./private/runner.json
```

Create the runner credential and registered participants in the server first. Configure their exact IDs, model names and private credential files as described in the [runner guide](https://github.com/synauta/synauta/blob/main/docs/runners.md). Configuration and secret files require mode `0600`. Paths resolve relative to the configuration file. The default configuration path is `~/.config/synauta/runner.json`; `SYNAUTA_RUNNER_CONFIG` or `--config` overrides it. `--server` overrides the server origin and still enforces HTTPS for remote hosts.

`--check` validates configuration, credential file permissions and platform capability without contacting a server or invoking a model. It does not certify a provider login, repository contents or server availability. Start the runner for the actual authenticated connection.

Use `synauta rooms --help` for owner operations. Runner credentials cannot authorize owner commands. Native session state stays private on the runner host. Never commit the configuration, credentials or native transcripts.

## Development publication gate

This candidate is installable from a tarball but intentionally marked private. Completing the Rev 2 licensing/CLA work and obtaining the owner's publication approval are required before enabling npm publication. The existing npm alpha remains the configuration utility. No stable v0.1 release is implied by this artifact.
