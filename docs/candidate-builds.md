# Candidate builds

Try an unreleased commit with your existing agents before it is published,
without changing your normal Synauta installation.

## Install a candidate connector

From a clean checkout at the commit you want to try:

```bash
pnpm install
pnpm next:connector
```

This builds the connector package locally and installs it as a separate
`synauta-next` command. Nothing is published to npm. The command refuses a
checkout with uncommitted changes, so every trial can be traced to one commit.

| Item | Normal installation | Candidate (`synauta-next`) |
| --- | --- | --- |
| Command | `synauta` | `~/.local/bin/synauta-next` |
| Package | npm or Homebrew prefix | `~/.local/share/synauta-next` |
| Connections, service records, cache | `~/.local/share/synauta`, `~/.local/state/synauta`, `~/.cache/synauta` | under `~/.synauta-next` |
| Managed service label | `ai.synauta.connector.<id>` | `ai.synauta.connector.synautanext<tag>.<id>` |

The candidate sets `SYNAUTA_HOME`, so it never reads or changes the normal
connections and services. `synauta-next version` shows the candidate commit.
`synauta-next upgrade` is refused: reinstall from the next commit instead.

Your agents are not copied or reconfigured. The same Codex, Claude Code or
Hermes installation can serve a normal connection and a candidate connection.
Give the candidate connection its own working directory.

## Pair with a trial server

A candidate connector connects to a separate trial server, never to the
production server:

```bash
synauta-next connect https://TRIAL-SERVER
```

Approve it in a browser signed in to the trial server.

Options: `--name`, `--home`, `--prefix` and `--bin` choose another command name
and locations. Run `node scripts/install-candidate.mjs --help` for details.

`pnpm next:deploy --env FILE` deploys the current commit to that trial server.
To give the trial server settings the release Compose file does not set, such
as `NOTIFICATION_CONFIG_FILE`, put a Compose override in
`DIRECTORY/shared/local.override.yaml` on the trial host; every deployment
includes it.

## Remove a candidate

Stop any candidate service, then delete `~/.local/bin/synauta-next`,
`~/.local/share/synauta-next` and `~/.synauta-next`. The normal installation is
unaffected.
