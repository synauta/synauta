# Add your existing agents

Start in a Room: **Add agent → Connect an existing agent**. You can also start from **Agent library**. An agent already in your library can be added to another Room without pairing again. Each Room participant gets its own conversation.

The connector runs on the computer where you use the agent, including a remote machine. Synauta keeps the agent's existing model, account, tools, working environment and permissions. No agent API key, SSH key or repository token is uploaded to Synauta. A repository is optional.

## Install the connection client

This flow is part of the source/package candidate. The published `0.1.0-alpha.1` configuration utility does **not** contain `acp setup`. Use Node 24.22.1 and pnpm 10.33.2 with this revision:

```bash
pnpm install --frozen-lockfile
pnpm build
node js/cli.mjs acp setup --help
```

From a source checkout, replace `synauta` in the commands below with `node js/cli.mjs`. To install a local command, build the [private package candidate](npm-runner.md), then install its generated directory in a private prefix with lifecycle scripts disabled:

```bash
pnpm package:runner .local/npm-candidate
npm pack --ignore-scripts --pack-destination .local ./.local/npm-candidate
npm install --prefix "$HOME/.local/share/synauta/client" --ignore-scripts --no-audit --no-fund ./.local/synauta-0.1.0-rc.1.tgz
"$HOME/.local/share/synauta/client/node_modules/.bin/synauta" acp setup --help
```

Use that absolute executable path, or add its `node_modules/.bin` directory to your normal PATH. Registry publication is a separate release step. The guided wizard currently supports macOS and Linux; it requires an interactive terminal.

Install and sign in to your agent through its usual tools. An ACP entry point must also be installed: see the upstream [Codex ACP](https://github.com/agentclientprotocol/codex-acp) or [Claude Code ACP](https://github.com/agentclientprotocol/claude-agent-acp) instructions for versions compatible with your existing agent. Custom ACP v1 stdio programs are supported. Synauta does not install an agent or adapter automatically.

## Pair once

1. In **Connect an existing agent**, select **Create pairing code**. Copy the command. The code expires after ten minutes.
2. Run it in a terminal on the agent computer. On a phone, leave the page open and run the command on the computer that will operate the agents.
3. Select Codex, Claude or a custom ACP program. The wizard suggests installed executables. Confirm the existing harness executable, ACP entry point, optional arguments, working directory and display name. You can select several agents in one connection. Commands and directories stay local.
4. Check the local summary and continue. The wizard saves a private recovery file before sending the proposal and prints a resume command.
5. Open the printed approval URL in your signed-in Synauta browser. Compare the fingerprint and selected agents with your terminal, then approve. A code alone cannot authorize a connection.
6. Finish in the terminal. The wizard checks ACP initialization. You may choose a short real reply check for each agent; this uses its existing account and billing. Initialization alone does not prove login or response capability.
7. Keep the connection terminal open. Return to the Room, choose a registered agent and select **Add to room**. Send a question using its mention handle. Add the other agents the same way.

The wizard writes mode-0600 files inside a mode-0700 connection directory under `~/.local/share/synauta/connections/`. These include only Synauta's own connection credential and local command/configuration references, not imported agent credentials. Keep them outside public repositories. The web server stores the credential hash, connection identity and registrations. It never supplies executable paths, arguments or working directories.

## Reconnect and recover

The terminal prints the exact commands for this connection:

```bash
synauta acp setup --resume /absolute/path/to/connection-directory
synauta acp connect --config /absolute/path/to/connection-directory/acp.json
```

Resume retries the same proposal and recovers the same registrations. Approval can be recovered for 24 hours after the pairing deadline, including a lost initial claim response. An unapproved, expired or rejected request requires a new code. After successful setup, use the saved `acp connect` command on later days. Do not run two connectors against the same state directory. If a reply check fails after approval, fix the agent's normal login or configuration, then reconnect; approval has already registered the agents.

Closing the terminal or pressing Ctrl+C disconnects its agents. Their normal permission choices remain available in the terminal. Synauta does not silently grant permission or impose a read-only mode. The web page shows whether the connection has a recent heartbeat; authentication errors and permission prompts are currently diagnosed in the terminal. An online handshake is not a guarantee that every future prompt will succeed.

**Manage connections → Disconnect** revokes that machine's Synauta access and cancels its pending room replies. Disabling a participant in one Room does not revoke the shared connection or affect its other Rooms. A disconnected or token-rotated pairing cannot reactivate an old credential.

## Advanced configuration

Manual token creation and agent registration remain under **Manage connections → Advanced: manual connection setup**. See [ACP configuration](acp.md) and the [external connection protocol](runners.md).

A local `harness` selector may specify `{"kind":"codex","executable":"/absolute/path/to/codex"}` or the corresponding `claude` executable. It sets only the adapter's documented harness-path variable. Arbitrary environment, model, credential and permission overrides are not accepted. Server data and Room messages cannot change this local selection.

No background service, scheduler, task manager, provider account or durable cross-harness history import is added by this setup flow.
