# Versions and manual upgrades

Synauta does not install updates automatically. Software versions use SemVer;
the runner wire protocol is versioned separately. The npm package contains the
CLI, runner and ACP connection layer. It does not update your agents, their
models, credentials, permissions or billing.

## Find what is actually running

- Open **About Synauta** (in the menu under your name) for web and server versions, source commit and build
  time. **What's new** opens the release notes for the running server.
- Open **Agents & connections** for each computer's last reported
  running connector version, host and compatibility status. Online/offline is a
  separate status. Offline versions are explicitly last-reported information.
- Run `synauta --version` for only the installed CLI's version number, preserving
  script compatibility. Run `synauta version` for its commit, build time and
  supported runner protocol. Installing a new binary does **not** update an
  already running process. The web inventory changes only after that process
  reconnects or sends a heartbeat from the new code.
- `GET /version` is public and includes only build and compatibility metadata.
  It includes the expected web build, minimum runner version and recommended
  runner version. Hosts and per-user connections require authentication.

Server 0.4.1 refuses connectors that report a version below 0.3.0, or an
incompatible protocol, with upgrade instructions; 0.2 connectors could not read
this server's registration reply already. 0.3 connectors are accepted with a
warning: **server 0.4.2 accepts only 0.4 connectors**,
and also refuses connectors that report no version (those before 0.2.1).
Upgrade with `npm install -g synauta@latest` and restart the connector. Before
1.0, support for old connectors ends after one release of warning, and the
changelog says so.

## Upgrade a connector on its own computer

Finish current agent work first. Keep the saved `acp connect --config ...`
command from initial setup; existing pairing and configuration remain valid.

`runner upgrade` is introduced in 0.2.1. For the first upgrade from an older
connector that does not recognize this command, run the npm or Homebrew command
below directly, then restart the saved connection. No new pairing is required.

```sh
synauta upgrade
```

This displays the detected installation method and command without changing
anything. Global npm installations use:

```sh
npm install -g synauta@latest
```

Homebrew installations use:

```sh
brew update && brew upgrade synauta/tap/synauta
```

To explicitly run the detected command:

```sh
synauta upgrade --yes
```

The short `synauta upgrade` command is available from 0.2.2. It upgrades the local
Synauta connector package only; it does not upgrade a remote server or an external
agent. `synauta runner upgrade` remains a compatibility alias with identical
behavior. On 0.2.1, use `synauta runner upgrade --yes` for the first upgrade; older
versions use their original package manager. Neither command requires a new pairing.

An unknown, project-local or source installation is not converted to a global
installation. The npm or Homebrew on PATH must target the same installation
prefix; a mismatch stops the upgrade before changing a package or service.
Windows npm layouts currently report an unknown installation; use the original
global npm command above and restart the foreground connector manually.
Update it using the original method. For a source checkout, check
out the desired reviewed release tag, install the locked dependencies and build
with the development toolchain documented in CONTRIBUTING.md.

**Foreground connection:** stop the old connector with Ctrl+C when it is idle,
then run the saved `synauta acp connect --config /absolute/path/acp.json` command.
No new approval is needed. Agent executables and profiles are unchanged.

**Optional Synauta-managed service:** foreground operation remains the default.
After stopping the foreground connector, operators who already use agents with
noninteractive authorization can explicitly install a user service:

```sh
synauta runner service install --config /absolute/path/acp.json
synauta runner service install --config /absolute/path/acp.json --yes
```

The first command previews; the second installs launchd on macOS or systemd on
Linux. This does not grant agent tool permissions. Requests requiring terminal
approval are cancelled, so keep foreground mode for agents needing interactive
approval. Services run as the current user, retain the selected Node executable
and PATH, and never use sudo. Keep that Node installation available. The service
records are private under `~/.local/state/synauta/services/`; generated launchd
jobs are named `ai.synauta.connector.*`, with corresponding systemd user units.
The service retains `SYNAUTA_UPDATE_CHECK` and `SYNAUTA_UPDATE_CACHE_DIR` when
set during installation. A failed initial service start can be retried with the
same install command; existing verified service files are reused.

The service starts at login and after a restart of the computer. If the
connector exits with an error, launchd or systemd starts it again after 30
seconds; a requested stop or upgrade stop is not undone. Rerunning the install
command for an existing, unmodified service updates its generated launchd job or
systemd unit to the current restart policy. A running service is first asked to
finish its current work, as during an upgrade.

**When a connection does not come online:** the connector prints the reason on
the terminal, or in `service.log` in its state directory for a service, and keeps
retrying. A rejected credential names the credential file to update after a
runner credential is rotated or revoked. If an agent's working directory or
repository checkout was moved or deleted, only that agent stays offline and the
connector names the missing path; move the folder back or update the path in
`acp.json`, then restart the connector. Changing the computer's name does not
affect the connection.

`synauta upgrade --yes` asks only these recorded services to stop claiming work,
waits for their idle acknowledgement, installs the package and restarts them.
If a service cannot become idle within 30 seconds, no package is changed. Let
its work finish and retry. Unmanaged services and foreground processes must be
restarted by their operator; Synauta does not discover or stop arbitrary agents.
A failed package-manager or service command does not claim upgrade success.
Stopped services remain stopped. Only running services belonging to this exact
installation are restarted. If the upgrade process is interrupted, its pause
request expires or is released when that process exits, so the connector can
resume without a permanent pause.

Afterward, confirm `synauta --version`, then verify that the connection is
**Online** with the new running version and **current** in the web app. If it
still shows the old version, the old process is still running or has not sent a
new heartbeat. Do not create a duplicate connection to fix a version display.

### Setup codes removed (0.4.2)

From 0.4.2 a computer connects, and reconnects, only by running
`synauta connect URL` on it and approving it in a browser signed in to Synauta.
The web app no longer creates setup commands, and `synauta acp setup --server URL
--code CODE` stops with a message pointing to `synauta connect URL`.

- Connections that are already running need nothing: they keep their credential
  and agents.
- To reconnect a disconnected computer, update the connector on it first, then
  run `synauta connect URL` and choose **Reconnects …** on the approval page.
  An older connector cannot reconnect through a 0.4.2 server: its setup-code
  calls are no longer served.
- A setup command copied before the upgrade, and a setup left half-done with an
  older connector, no longer work. Run `synauta connect URL` instead.
- The server migration removes pairings that were created with a code and never
  approved.

## Web and hosted Synauta

An open tab checks public build metadata periodically and when focused. A
different expected build displays **A new version is available. Reload.** The
button activates a waiting Synauta worker, if present, before reloading. Reload
is explicit and is disabled while a draft, upload, pending send or open form
could be lost. Send or copy the draft and close the form first. This release
does not reintroduce offline caching, push notifications or passkeys; legacy
Synauta service workers continue to retire themselves.

Hosted users do not update the server. The operator deploys reviewed, tagged
releases through the hosting repository. Hosted `app.synauta.ai` disables public
release polling; local connectors can still check npm unless opted out.

## Self-hosted server

Back up PostgreSQL, attachments and private deployment configuration first.
Retain the previous image digest and its matching backup. Set the Compose image
to the desired published `ghcr.io/synauta/synauta:server-vX.Y.Z` tag or immutable
digest. Source-build Compose users should check out and build that tag instead.
For a deployment using published images:

```sh
docker compose pull
docker compose up -d
```

The server applies reviewed migrations on startup under a PostgreSQL advisory
lock. A migration failure stops startup. The example Compose migration service
also remains supported. Check `/health/ready`, `/version`, login and retained
room/attachment data before reopening access. Version 0.2.2 adds execution-budget
accounting, resource allocations, fair-admission state, attempt timing and connector
readiness. Existing room limits and schedules are retained. Follow the release's
[rollout and trial checklist](verification/v0.2.2-release-checklist.md).
Do not assume an older image can reverse a migration; restore the matched
database/files backup when a migration rollback requires it.

## Retired integrations

Synauta sometimes stops supporting a way of connecting an agent, as it did for the server-run models before 0.0.5. After such a release, agents and room seats made that way are marked retired:

- They disappear from a room's participants, mentions, tasks and the **Add agent** list, and cannot be enabled, added to a room or sent work.
- Their past messages stay in the room under their name. Messages and run history are append-only and are not rewritten by an upgrade.
- Nothing is deleted automatically. Removing retired data is a separate, explicit operator decision, made after a backup.

Connect the agent again through a current connection to keep working with it.

## Release checks and privacy

The server checks only the public latest stable GitHub Release. Connectors
check only the public npm `latest` package metadata. Requests send a standard
`Synauta/<version>` user agent and an accept header, without room, host, agent,
credential, repository or account information. No model or agent is invoked.

Successful and failed attempts are cached for at least 24 hours across restarts.
The server defaults to `.local/updates`; the connector defaults to
`~/.cache/synauta`. `SYNAUTA_UPDATE_CACHE_DIR` selects a persistent writable
directory. If the cache cannot be written, no network check is made. The example
Compose file mounts `.local/updates`; provision it for the container UID.
Offline or failed checks display unavailable, not a fabricated up-to-date result.
Notices go to stderr for connectors, never MCP stdout or JSON command output.

```sh
export SYNAUTA_UPDATE_CHECK=0
```

Set this in the server or connector environment to disable checks. Checks are
also disabled in CI and tests. A running process must be restarted to inherit a
changed environment. Browser stale-build detection still works because it reads
your own server rather than a release registry. No upgrade, service install or
restart happens without an explicit command.
