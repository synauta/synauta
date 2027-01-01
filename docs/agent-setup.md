# Add your existing agents

Start in a Room: **Add agent → Connect an existing agent**. You can also start from **Agents & connections** in the sidebar. The **Agents** view lists room participants and their connection names; **Connections** lists the computers or integrations and the agents each one carries. Inactive history is collapsed separately. An agent already in your library can be added to another Room without pairing again. Each Room participant gets its own conversation.

The connector runs on the computer where you use the agent, including a remote machine. Synauta keeps the agent's existing model, account, tools, working environment and permissions. No agent API key, SSH key or repository token is uploaded to Synauta. A repository is optional.

## Install the connection client

On the computer where your agents run, install or update the connector with npm
(Node.js 24 or later; 24.22.1+ and 26 are tested):

```bash
npm install -g synauta
synauta --version
```

Installing the connector does not require a source checkout or pnpm. A
[Homebrew tap](https://github.com/synauta/homebrew-tap) follows stable releases
after they have proven themselves, so it may be a version behind; use one of npm
or Homebrew, not both (`command -v synauta` shows which copy runs). The Python
package named `synauta` is an unrelated legacy configuration utility and does
not connect agents.

`synauta connect` supports macOS and Linux. For Windows, see [Windows](#windows).

If the shell says `command not found: synauta`, install the connector above and ensure your package manager's executable directory is on PATH. Do not paste Markdown link syntax into the server argument: use a plain URL such as `https://your-synauta.example`.

For source development, the reproducible build toolchain remains Node 24.22.1 and pnpm 10.33.2. Use `pnpm install --frozen-lockfile`, `pnpm build`, then `node js/cli.mjs acp setup --help`. Build the [private package candidate](npm-runner.md) to test a release locally; candidate builds are separate from registry publication.

Install and sign in to your agent through its usual tools. An ACP entry point must also be installed, for example
`npm install -g @agentclientprotocol/claude-agent-acp @agentclientprotocol/codex-acp`; see the upstream [Codex ACP](https://github.com/agentclientprotocol/codex-acp) or [Claude Code ACP](https://github.com/agentclientprotocol/claude-agent-acp) instructions for versions compatible with your existing agent. Hermes provides its own [native ACP entry point](https://hermes-agent.nousresearch.com/docs/user-guide/features/acp), and so does [Grok Build](#grok-build). Custom ACP v1 stdio programs must support the per-session MCP tools used by Synauta; initialization alone is not a compatibility guarantee. Synauta does not install an agent or adapter automatically.

## Windows

The Synauta website works in a browser on Windows. Connecting agents that run directly on
Windows is not supported: `synauta connect` stops with a message.

You can try [WSL2](https://learn.microsoft.com/windows/wsl/install), which runs Linux on
Windows. It is not tested yet. Install Node.js, `synauta` and your agents **inside** WSL,
sign in to the agents there, and run `synauta connect` there. Agents installed on the
Windows side are not found reliably. To keep the connection running in the background,
[turn on systemd in WSL](https://learn.microsoft.com/windows/wsl/systemd). Agents are
connected only while WSL runs.

Or connect the agents on another computer with macOS or Linux, and use the rooms from
Windows in the browser.

## Add agents

On the computer where your agents run, from the folder you want them to work in:

```bash
synauta connect https://your-synauta.example
```

1. Setup shows the computer's name and lists the agents it finds (step 3 below).
2. It prints a link and a fingerprint. Open the link in a browser where you are signed in to Synauta, on any device. Signing in first is fine: the page opens after you sign in.
3. Check that the page shows the same computer, agents and fingerprint, tick the confirmation and select **Approve this computer**. Reject anything you did not start yourself: an approved computer receives room work for its agents. The request waits for up to 24 hours; the ten minutes to approve start when you open the link.
4. Setup then starts the agents and runs the connection in the background, as below.

Next to each agent, setup shows whether its harness has a browser tool, for
example "browser: Playwright (visible window, sign-ins kept)". To let agents
check web pages, see [browser use by agents](browser-use.md).

When adding agents, setup asks for their working folder. It suggests the folder you ran
it from, but never your home folder. It can be one project or a folder that holds
your projects, such as `~/dev`: agents start there and can work in the projects
inside it, within their own permissions (Codex, for example, writes only inside
it by default).

Setup and `synauta acp check --config FILE` show the permission wait for each
agent against the default two-hour work turn. Individual turns can differ.
For Hermes the connector asks the selected profile for `approvals.timeout`.
If it is shorter, type **yes** at the local prompt to raise it to 7200 seconds
for that profile, including uses outside Synauta. Enter, no answer and any
other response leave it alone. Restart running agents after changing it.
An unknown wait means the program did not expose a usable value. It gives
no assurance that the program will wait for a whole turn.

With room for two concurrent calls, setup asks each agent to count to 100.
Once the count starts streaming, a separate read-only advice session must
reply before the count finishes. With room for one call, setup asks only
for a one-word reply.
These checks can use up to two replies per agent from your allowance.
Advice stays queued when parallel replies cannot be verified. An agent that
fails is listed with the reason and, for common causes, the fix: for example
`brew upgrade --cask claude-code` for an outdated Claude Code, signing in with
`claude` then `/login`, signing in to Grok Build with `grok login`, or setting a model Codex can use. The connection is saved
either way; after fixing, run `synauta acp check --reply --config FILE`.

The page where you approved the computer, and **Agents & connections**, also show an
agent that did not reply and what to do about it. Only the kind of problem is sent to
Synauta, never the agent's own error text. The notice goes away when a later check
succeeds or the agent replies in a room.

### Several agents from one program

Enter a number twice, for example `2,2`, to run two agents. For Codex,
Claude Code, Grok Build and custom ACP programs, choose for each agent independently.

- **shared** uses the program's usual memory and sign-in. Choose it twice for
  two agents that can work in parallel with the same settings.
- **own** creates a fresh private folder for that agent under Synauta's local
  data directory. Setup sets `CODEX_HOME` for Codex, `CLAUDE_CONFIG_DIR` for
  Claude Code or `GROK_HOME` for Grok Build. For a custom program, enter only the name of the state folder
  variable its documentation specifies. Choose shared if it has no such setting.

For **own**, run the displayed command in a separate terminal on this computer.
Sign in once through the program itself, then press Enter in setup. Never enter
account credentials in Synauta. The private `acp.json` records the choice under
`setup.memory` and the folder under `env`. Restarting uses that same folder.
These settings depend on the program honoring its variable and do not restrict
file access. Agents using one program on this computer share its account and
usage limits even with separate folders.

Run `synauta connect` with the same server again and choose **add** to extend
the connection. Approve the new agents in the browser. The existing agents keep
their settings when the background service restarts.

### Reconnect a disconnected computer

Run `synauta connect https://your-synauta.example` on that computer. Choose
**reconnect** to reuse its saved agents, profiles, working folders and memory
choices, including agents added later. Choose **new** for a separate connection.
A single pairing or reconnect request can include up to 16 agents.

The approval page lists your disconnected computers and asks whether this is a
new computer or one of them. When this computer still has its earlier connection
saved, that computer is already selected. Choose it, check the fingerprint, and
select **Approve and reconnect**: the computer keeps its name, and the agents you
select again keep their places in your rooms. The page says so before you approve:
its agents not selected again stop working in rooms. The old
credential stays revoked. When the computer still has the earlier connection
saved, setup writes the new credential into that connection, so its saved
commands and background service keep working; otherwise it stops the old
background service of the connection it replaces. A computer that is still connected cannot be taken over;
disconnect it first.

If setup offers to add agents to the earlier connection and that connection was
disconnected, it says so and asks to connect again instead.

### Approvals

Some agents ask before a step, for example before writing a file outside their folder. Synauta never changes the agent's own settings. When steps are answered in Synauta, the connector starts each work item's session in the mode in which the program asks, also when it reopens a session, and only if the program had a mode that asks less. If the program does not confirm that mode, the room says so.

What each program does in a work item:

- **Claude Code** asks before each command, file read and file change. Synauta allows these without a question, and records each one: reading and changing ordinary files in the item's copy, the repository commands that the owner allowed, and a short fixed list of commands: `pwd`, `ls`, `cat`, `head`, `tail`, `wc`, `grep`, `rg`, `git status`, `git diff`, `git log`, `git add` and `git commit`. Every path must stay in the copy, also through links, and may not look like sign-in data. Synauta recognises possible sign-in data by file and folder names, not by content. This also counts for files that the command does not name: the changed files that `git diff`, `git add` or `git commit` takes up, and every file that a folder search can meet. Only program source files, such as `token.ts`, may appear there whatever their name. Joined commands count only if each part is on the list. A commit asks when the repository has git hooks. Everything else asks the owner.
- **Codex** keeps its own mode and works in its own sandbox. It does not ask before it changes files in the item's copy or runs commands in the sandbox. It can read any file your account can read, also outside the item's copy and files with sign-in data. In its usual mode its own automatic review, not the owner, decides about steps outside the sandbox.
- **Hermes** asks before it changes a file. It does not ask before it reads files or runs most commands, also outside the item's copy. To make it ask before every command, add `terminal: ask` under `approvals.tools` in the settings of its profile. Its file reading still does not ask.
- **Grok Build and custom programs** decide themselves. Synauta does not know what they do without asking.

Claude Code and Grok Build may also ask before they use the room tools that Synauta gives them for the turn, such as reporting progress or submitting a result. The connector allows each such call once by itself, because these tools check the turn themselves. It recognizes them by the exact server name `synauta_room` and tool name. Do not give another MCP server that name: Grok Build does not say where a server comes from. Commands, file changes and all other tools still ask.

When an agent asks, Synauta shows the request under **Needs you** in the room's panel and in the **Inbox**, on a phone too. It shows the agent, the room, the step and its details, with the agent's own choices, such as **Allow once** or **Reject**. Only that agent's step waits; other agents keep working. The program may stop waiting before the turn ends. The request then closes by itself: the step was not done, and that is not a refusal. In a work item you can then [have the agent ask again](work-items.md#steps-nobody-answered). A written answer can express consent, but only the owner can allow a pending step on its active card. The room records who answered and what, without the step's details.

Answering in Synauta lets your Synauta server approve steps on that computer, so setup asks the computer's owner, not the server, to allow it. It is on for new connections. To keep approvals only in a terminal on that computer instead, run setup with `--approvals terminal`, or change an existing connection with `synauta acp approvals terminal --config …/acp.json` and restart it (`synauta acp stop`, then `synauta acp start`). In terminal mode a background connection declines such steps; run `synauta acp connect --config …` in a terminal to answer them there. Connections set up before this option answer only in a terminal until you switch them with `synauta acp approvals synauta --config …`.

`synauta acp setup … --foreground` keeps the connection in the terminal so you can watch it; approvals still go where the connection's setting says.

The wizard writes mode-0600 files inside a mode-0700 connection directory under `~/.local/share/synauta/connections/`. These include only Synauta's own connection credential and local command/configuration references, not imported agent credentials. Keep them outside public repositories. The web server stores the credential hash, connection identity and registrations. It never supplies executable paths, arguments or working directories.

## Offline, disconnected and removed

- **Offline**: the connection is valid but not running, for example after the computer was off. Run `synauta acp start` on that computer. No new approval is needed.
- **Disconnected**: **Manage → Disconnect** on the computer's card revokes its Synauta access and cancels its pending room replies. It cannot be undone. **Reconnect** on a disconnected computer shows the `synauta connect` command to run on it; approve it as reconnecting that computer (see above).
- **Removed**: **Remove** takes a disconnected computer off the list. Its agents stay in past conversations but can no longer be added to rooms. Only disconnected computers can be removed.

If setup stops, continue with the printed `synauta acp setup --resume …` command. Resume asks again with the same credential and gets the same request back, and recovers an approval for 24 hours after the request's ten minutes run out. Only the computer holding the credential can collect the approval. A denied or expired request, or a connection disconnected since, requires running `synauta connect` again. After an approved reconnect, both the printed command and `--resume` on the original connection's folder continue without a new approval; the temporary setup folder is removed once the connection has started. Do not run two connectors against the same state directory.

Disabling a participant in one Room does not revoke the shared connection or affect its other Rooms.

## Advanced configuration

Manual token creation and agent registration remain under **Agents & connections → Advanced: manual connection setup**. See [ACP configuration](acp.md) and the [external connection protocol](runners.md).

A local `harness` selector may specify `{"kind":"codex","executable":"/absolute/path/to/codex"}` or the corresponding `claude` executable. It sets only the adapter's documented harness-path variable. The local operator can also configure [per-agent environment variables](acp.md#separate-or-shared-program-state). Server data and Room messages cannot change this local selection.

No background service, scheduler, task manager, provider account or durable cross-harness history import is added by this setup flow.

## Hermes

The `hermes` preset is published in 0.1.0-rc.3. Upgrade the server first, then install the matching connector. Earlier servers reject the new pairing kind. See [published versions versus candidate source](packages-and-releases.md).

Use your existing Hermes installation and account. Verify ACP support before running `synauta connect`:

```bash
command -v hermes
hermes acp --check
```

For an existing named profile, use `hermes --profile marketing acp --check` instead. If ACP support is missing, follow the [official Hermes ACP installation instructions](https://hermes-agent.nousresearch.com/docs/user-guide/features/acp) for your existing installation. Synauta does not update Hermes, create profiles, select a provider or copy its credentials. Hermes' ACP toolset is controlled by Hermes and may differ from its ordinary chat toolset.

When `hermes` is on PATH, setup looks for profiles under `~/.hermes/profiles`
or the profiles directory of your `HERMES_HOME`. It checks directory entries
without reading credentials or running Hermes. If it finds named profiles, pick
the numbers for the profiles you want, including **default** if desired. Setup
runs each with `hermes --profile NAME acp` and leaves the active profile alone.
With no named profiles it offers the usual `hermes acp` command.

Each agent is named after its computer and profile: `studio-hermes-dev` for the
profile `dev`, and `studio-hermes` for **default**. People in your rooms see that
name; rename the agent in Synauta if the profile name should stay private. Profile
folders and settings stay on the computer. For an unusual layout, choose **Custom ACP
program** with the absolute path to Hermes and arguments such as
`["--profile","marketing","acp"]`. Use a public agent name and choose **shared**
to leave that profile's settings intact.

### Owner-operated acceptance

The preset and synthetic tests are implementation evidence. On 2026-12-02 the owner reported successful Hermes connection and accepted the v0.1 release scope; see the [release record](verification/v0.1.0-release.md). That report does not claim every reply/collaboration check below was completed. For a fuller compatibility check with your own Hermes:

- Hermes appears by its chosen name and type in browser pairing approval.
- A room message receives a reply from the intended Hermes configuration.
- Hermes can discuss the same work with an existing Codex or Claude participant, including a bounded invitation in a collaborative room.
- Any permissions remain under the agent's normal policy; Synauta does not grant additional permissions. Stop and disconnect behave as documented.
- Reconnect using the printed connection command and confirm the registration still works.

Report the failing step and redacted error if any. Do not share credentials, profile exports, private conversation transcripts or connection tokens in public issues.

## Grok Build

Grok Build has its own kind from 0.4.5. Upgrade the server first, then the connector.

Install it as its [documentation](https://docs.x.ai/build/overview) describes and sign in
with `grok login`. When `grok` is on PATH, setup lists it and names the agent after the
computer, for example `studio-grok`. It runs `grok agent stdio`; there is no adapter to
install. Finding it does not start it or look at its account. When setup does not find
it, setup says how to add it. When it is signed out, the reply check says to run
`grok login`.

**Shared or own.** *Shared* uses your usual sign-in, settings and memory. *Own* gives the
agent a folder of its own through `GROK_HOME`, which holds its sign-in, settings,
conversations and memory. Run the `GROK_HOME=… grok login` command that setup shows.
If `GROK_HOME` is set in the terminal where you run setup, *shared* means that folder:
setup saves its path in the private `acp.json`, so the background service uses the same
sign-in. To move to another folder later, add the agent again.
Two limits come from Grok itself:

- With its own folder it still reads settings, rules, skills, hooks and MCP servers from
  `~/.claude` and `~/.cursor`. Most of it can be turned off under `[compat.claude]` and
  `[compat.cursor]` in the folder's `config.toml`; Grok's configuration guide lists the
  keys. They do not cover the permission rules in Claude Code's settings files.
- Agents with separate folders still share an account and its usage limits when you sign
  them in to the same account. Tools connected to that account, such as an MCP connector,
  come with it into every folder. To keep them out, use another account or remove them there.

**Approvals and plan mode.** Grok decides itself which steps need approval: it runs
read-only commands and a few harmless ones, such as `touch`, without asking. You answer the
others in Synauta as for other agents. It also asks for each Synauta room tool the first
time; choose **always allow** there, or it asks again every time. Declining a step skips
only that step, and the turn goes on. The turn goes on after up to five declined steps, then it
ends.

When it has written a plan in
its plan mode, Synauta asks **Approve the plan and start the work**. **Keep planning**, or no
answer, leaves it in plan mode and nothing is started. The approval shows up to 4,000 characters,
where quotes and line breaks count twice. A longer plan is shown shortened and says so. Grok's own question window is not available in a
room; it asks you by ending its turn with a question.

**Versions.** A server before 0.4.5 refuses the request, and setup says that the server is
older and does not know Grok Build; nothing is connected. A connector before 0.4.5 does not
offer Grok Build, and refuses to start with a configuration that contains it (`Invalid ACP
connection configuration`). An existing connection where you added Grok as a custom
program keeps working as **Custom**, with its places in rooms. To give it the new kind,
add it again as a new agent.

What was tested, and with which version, is in the
[verification record](verification/v0.4.5-grok-build.md).

### Cursor's `cursor-agent`

The older `cursor-agent` program stays under **Custom ACP program**. Sign in with its own
command first (`cursor-agent login`). Then enter its absolute path and the arguments
`["acp"]`. For **own**, enter the state folder variable that its documentation names, or
choose **shared**.

It has not been tried with Synauta. From [its documentation](https://cursor.com/docs/cli/acp),
expect one gap: it asks questions and presents plans through requests of its own
(`cursor/ask_question`, `cursor/create_plan`), which Synauta does not answer. Use it in its
normal agent mode rather than its plan mode.
