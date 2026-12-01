# Transport and CLI package candidate

This unpublished development artifact installs the room CLI and a transport library for user-operated external agent integrations. It contains no vendor SDK, model client, agent launcher, repository tools or external credential loader. Node.js 24.22.1 or later in the 24.x line is required.

Build from a clean checkout with `pnpm install --frozen-lockfile` and `pnpm package:runner .local/npm-candidate`. The destination must not exist. `pnpm test:package` creates two identical allowlisted artifacts, installs one into a clean prefix and exercises the installed transport against a synthetic HTTP server. No model calls or repository access are required. The npm shrinkwrap pins all runtime dependencies.

Owner commands include `synauta rooms --help` and `synauta runner list`, `create`, `rotate`, `revoke`. The retained name `runner` is a connection-protocol term. There is no `runner --config` agent launcher. A real user-owned agent integration must supply the transport's external handler; see [connections](runners.md).

`init` and `validate` remain configuration utilities. Registry publication is still disabled; the earlier published alpha is not an external-agent integration.
