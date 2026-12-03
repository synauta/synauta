# Synauta connector

This package installs the room CLI, external transport library and ACP client for user-selected agent commands. It contains ACP/MCP protocol libraries, but no vendor agent SDK, model client, replacement harness, repository tools or external credential loader. The user's separately installed ACP entry point runs in its existing environment. Node.js 24.22.1 or later in the 24.x line, or Node.js 26.x, is supported. Node 26 support starts with synauta@0.1.0-rc.2.

Install or update with `npm install -g synauta@latest`, then check `synauta --version`. In the web app, open **Agents & connections** or **Add agent** in a room and choose **Connect existing agents**. Prepare your agent's ACP entry point before generating the ten-minute pairing code. One setup can register multiple agents; the terminal asks which executables, directories and display names to use.

The `hermes` choice, introduced in 0.1.0-rc.3 and retained in 0.1.0, uses the existing Hermes executable with `acp`, or `--profile NAME acp` for an existing profile. Codex and Claude still use their own ACP adapters. Both server and connector must support the Hermes pairing kind. The display name does not select the underlying account or profile.

See [repositories, package versions and licenses](https://github.com/synauta/synauta/blob/main/docs/packages-and-releases.md). The runner is included in this npm package; it is not a separate repository or an agent to configure.

Build from a clean checkout with `pnpm install --frozen-lockfile` and `pnpm package:runner .local/npm-candidate`. The destination must not exist. `pnpm test:package` creates two identical allowlisted artifacts, installs one into a clean prefix, exercises the installed transport against a synthetic HTTP server and initializes a synthetic ACP process through the installed CLI. No model calls or repository access are required. The npm shrinkwrap pins all runtime dependencies.

Owner commands include `synauta rooms --help` and `synauta runner list`, `create`, `rotate`, `revoke`. The retained name `runner` is a connection-protocol term. Use `synauta acp setup --server URL --code CODE` for the [guided connection flow](https://github.com/synauta/synauta/blob/main/docs/agent-setup.md). Use `synauta acp check --config FILE` to initialize your selected agents, then `synauta acp connect --config FILE` to join rooms. Keep an interactive terminal for normal agent permission requests. See the [ACP setup guide](https://github.com/synauta/synauta/blob/main/docs/acp.md). There is no `runner --config` replacement-agent launcher.

`init` and `validate` remain configuration utilities. The earlier published alpha is not an external-agent integration. Local candidate manifests remain private until the explicit release step.

## License and source

Starting with `synauta@0.1.0-rc.1`, the combined npm package uses AGPL-3.0-only because it contains the runner implementation and built-in ACP integration, in addition to the CLI and protocol schemas. It does not contain the server or web application. `runtime/contracts` and the retained legacy configuration files remain Apache-2.0. See the per-runtime `LICENSE` files, `LICENSES/`, `NOTICE` and the [package mapping](https://github.com/synauta/synauta/blob/main/docs/adr/0007-licensing.md).

`SOURCE.md` identifies the exact source revision and provides its download and build instructions. A candidate built from a modified checkout is explicitly marked unpublished; rebuild from the approved clean commit before distribution. The owner confirmed the license mapping. See `CHANGELOG.md` for the transition from the Apache-2.0 configuration alpha and `NOTICE` for retained Apache components.
