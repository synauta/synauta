# Add your existing agents

Start in a Room: **Add agent → Connect an existing agent**. You can also start from **Agents & connections** in the sidebar. The **Agents** view lists room participants and their connection names; **Connections** lists the computers or integrations and the agents each one carries. Inactive history is collapsed separately. An agent already in your library can be added to another Room without pairing again. Each Room participant gets its own conversation.

The connector runs on the computer where you use the agent, including a remote machine. Synauta keeps the agent's existing model, account, tools, working environment and permissions. No agent API key, SSH key or repository token is uploaded to Synauta. A repository is optional.

## Install the connection client

On the computer where your agents run, install or update the public npm connector:

```bash
node -v
npm install -g synauta@latest
synauta --version
```

For the stable connector on macOS or Linux, Homebrew is an alternative:

```bash
brew install synauta/tap/synauta
synauta --version
```

The [Synauta tap](https://github.com/synauta/homebrew-tap) currently installs 0.1.0 and manages Node for this command. Choose npm or Homebrew, not both on the same PATH; use `command -v synauta` to confirm which copy runs. The M1–M4 trial requires `npm install -g synauta@0.2.0-rc.1` for its matching connector. See [installation methods and upgrades](npm-runner.md#install).

The connector supports **Node.js 24.22.1 or later in the 24.x line, or Node.js 26.x**. Node 26 support starts with **Synauta 0.1.0-rc.2**. If `synauta --version` reports rc.1, update the package before using Node 26. The old 0.1.0-alpha.1 configuration utility does not contain `acp setup`. Installing the connector does not require a source checkout or pnpm. The interactive setup wizard supports macOS and Linux; Windows requires manual ACP configuration.

If the shell says `command not found: synauta`, install the connector above and ensure your package manager's executable directory is on PATH. Do not paste Markdown link syntax into the server argument: use a plain URL such as `https://your-synauta.example`.

For source development, the reproducible build toolchain remains Node 24.22.1 and pnpm 10.33.2. Use `pnpm install --frozen-lockfile`, `pnpm build`, then `node js/cli.mjs acp setup --help`. Build the [private package candidate](npm-runner.md) to test a release locally; candidate builds are separate from registry publication.

Install and sign in to your agent through its usual tools. An ACP entry point must also be installed: see the upstream [Codex ACP](https://github.com/agentclientprotocol/codex-acp) or [Claude Code ACP](https://github.com/agentclientprotocol/claude-agent-acp) instructions for versions compatible with your existing agent. Hermes provides its own [native ACP entry point](https://hermes-agent.nousresearch.com/docs/user-guide/features/acp). Custom ACP v1 stdio programs must support the per-session MCP tools used by Synauta; initialization alone is not a compatibility guarantee. Synauta does not install an agent or adapter automatically.

## Pair once

1. In **Connect existing agents**, finish the installation checks first, then select **Create pairing code**. Copy the command. The code expires after ten minutes.
2. Run it in a terminal on the agent computer. On a phone, leave the page open and run the command on the computer that will operate the agents.
3. Select Codex, Claude Code, Hermes or a custom ACP program. The wizard suggests installed executables. Confirm the existing harness executable, ACP entry point, optional arguments, working directory and display name. You can select several agents in one connection. Commands and directories stay local.
4. Check the local summary and continue. The wizard saves a private recovery file before sending the proposal and prints a resume command.
5. Open the printed approval URL in your signed-in Synauta browser. Compare the fingerprint and selected agents with your terminal, then approve. A code alone cannot authorize a connection.
6. Finish in the terminal. The wizard checks ACP initialization. You may choose a short real reply check for each agent; this uses its existing account and billing. Initialization alone does not prove login or response capability.
7. Choose whether the connection runs in the background (the default on macOS and Linux with the published package) or in this terminal. A background connection survives closing the terminal and restarting; keep it in the terminal if your agent asks for permission there. Return to the Room, choose a registered agent and select **Add to room**. Send a question using its mention handle. Add the other agents the same way.

The wizard writes mode-0600 files inside a mode-0700 connection directory under `~/.local/share/synauta/connections/`. These include only Synauta's own connection credential and local command/configuration references, not imported agent credentials. Keep them outside public repositories. The web server stores the credential hash, connection identity and registrations. It never supplies executable paths, arguments or working directories.

## Reconnect and recover

The terminal prints the exact commands for this connection:

```bash
synauta acp setup --resume /absolute/path/to/connection-directory
synauta acp connect --config /absolute/path/to/connection-directory/acp.json
```

Resume retries the same proposal and recovers the same registrations. Approval can be recovered for 24 hours after the pairing deadline, including a lost initial claim response. An unapproved, expired or rejected request requires a new code. After successful setup, use the saved `acp connect` command on later days. Do not run two connectors against the same state directory. If a reply check fails after approval, fix the agent's normal login or configuration, then reconnect; approval has already registered the agents.

Closing the terminal or pressing Ctrl+C disconnects its agents. Their normal permission choices remain available in the terminal. Synauta does not silently grant permission or impose a read-only mode. The web page shows whether the connection has a recent heartbeat; authentication errors and permission prompts are currently diagnosed in the terminal. An online handshake is not a guarantee that every future prompt will succeed.

**Agents & connections → Connections → Disconnect** revokes that machine's Synauta access and cancels its pending room replies. Disabling a participant in one Room does not revoke the shared connection or affect its other Rooms. A disconnected or token-rotated pairing cannot reactivate an old credential.

## Advanced configuration

Manual token creation and agent registration remain under **Agents & connections → Connections → Advanced: manual connection setup**. See [ACP configuration](acp.md) and the [external connection protocol](runners.md).

A local `harness` selector may specify `{"kind":"codex","executable":"/absolute/path/to/codex"}` or the corresponding `claude` executable. It sets only the adapter's documented harness-path variable. Arbitrary environment, model, credential and permission overrides are not accepted. Server data and Room messages cannot change this local selection.

No background service, scheduler, task manager, provider account or durable cross-harness history import is added by this setup flow.

## Hermes

The `hermes` preset is published in 0.1.0-rc.3. Upgrade the server first, then install the matching connector. Earlier servers reject the new pairing kind. See [published versions versus candidate source](packages-and-releases.md).

Use your existing Hermes installation and account. Verify ACP support before generating a pairing code:

```bash
command -v hermes
hermes acp --check
```

For an existing named profile, use `hermes --profile marketing acp --check` instead. If ACP support is missing, follow the [official Hermes ACP installation instructions](https://hermes-agent.nousresearch.com/docs/user-guide/features/acp) for your existing installation. Synauta does not update Hermes, create profiles, select a provider or copy its credentials. Hermes' ACP toolset is controlled by Hermes and may differ from its ordinary chat toolset.

In the Synauta wizard:

1. Select `hermes` at **Agent type**.
2. Confirm the absolute path of your existing `hermes` executable. The suggestion is the first executable found on the terminal's PATH; you can select another installed copy.
3. Enter an existing profile name if you use one. Leave it blank to follow Hermes' own current profile selection. Explicit `--profile` selects that profile for this invocation without changing Hermes' sticky default. See [Hermes CLI reference](https://hermes-agent.nousresearch.com/docs/reference/cli-commands).
4. Accept the generated arguments: `["acp"]`, or `["--profile","marketing","acp"]`. Advanced custom arguments remain local.
5. Choose the working directory and a display name such as `Marketing Hermes`. The display name is only a label. Select **yes** when asked to add another agent if needed.
6. Review and approve the pairing fingerprint in the browser, then choose the optional real reply check in the terminal. Keep the connector running.
7. Add the registered Hermes participant to a room and address its handle.

Shell aliases/functions are not executable paths. Select the real installed command with the appropriate existing profile arguments, or an existing executable wrapper. Synauta does not enumerate private agent configurations or infer accounts from display names.

### Owner-operated acceptance

The preset and synthetic tests are implementation evidence. On 2026-12-02 the owner reported successful Hermes connection and accepted the v0.1 release scope; see the [release record](verification/v0.1.0-release.md). That report does not claim every reply/collaboration check below was completed. For a fuller compatibility check with your own Hermes:

- Hermes appears by its chosen name and type in browser pairing approval.
- A real reply check succeeds, and a room message receives a reply from the intended Hermes configuration.
- Hermes can discuss the same work with an existing Codex or Claude participant, including a bounded invitation in a collaborative room.
- Any permissions remain under the agent's normal policy; Synauta does not grant additional permissions. Stop and disconnect behave as documented.
- Reconnect using the printed connection command and confirm the registration still works.

Report the failing step and redacted error if any. Do not share credentials, profile exports, private conversation transcripts or connection tokens in public issues.
