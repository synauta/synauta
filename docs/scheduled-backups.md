# Scheduled backups

Synauta's consistent backup tool briefly stops only the server in the explicitly configured Compose project, dumps PostgreSQL, archives the matching attachment directory, and restarts the server with a readiness wait. The scheduled wrapper adds unique backup names, a job lock and private success/failure status. It does not install a scheduler, copy private data to another host or delete older backups automatically.

## Private configuration

Use reviewed scripts from a tagged source release with the digest-pinned deployment. Keep them at a stable absolute path that the scheduler can access. Create a private `0700` backup directory outside the deployment tree and a `0600` configuration file:

```json
{
  "version": 1,
  "deploymentDirectory": "/srv/synauta",
  "backupDirectory": "/srv/synauta-backups"
}
```

The deployment must have the reviewed `compose.yaml` and a private `.env` with its dedicated project name, immutable image digest, loopback port and exact public origin. Configuration and backup-directory symlinks are refused; canonical backup storage cannot contain the deployment or be inside it. Configuration validation does not invoke Docker or create a backup:

```sh
node scripts/ops/scheduled-backup.mjs check /srv/private/backup-job.json
```

Run an approved manual drill before scheduling:

```sh
node scripts/ops/scheduled-backup.mjs run /srv/private/backup-job.json
node scripts/ops/scheduled-backup.mjs status /srv/private/backup-job.json
```

The first command interrupts active work during the consistency window; Synauta marks interrupted runs for explicit review rather than replaying them. Run it during an agreed maintenance period. The status command exits nonzero for a missing/failed/running job, invalid status or a last success older than 36 hours. Its output contains state and timestamps, not paths, transcripts, keys or dump contents. A local success does not establish an independent copy or successful restore.

## macOS launchd

Prepare a LaunchAgent without installing or starting it:

```sh
node scripts/ops/create-backup-job.mjs \
  --config /srv/private/backup-job.json \
  --node /opt/homebrew/bin/node \
  --output /srv/private/org.synauta.backup.example.plist \
  --hour 3 --minute 0
```

Use the host's verified absolute Node path. The job executes an argument array directly, without a shell. Its label includes the exact Compose project name. The schedule uses the **host's local timezone**, not the browser's timezone. It does not run at load or loop on failure. Log files stay in the private backup directory.

Review the generated plist, stable script paths, maintenance time, log locations and recovery plan before loading it into the intended user's LaunchAgents domain. Docker must be running and accessible to that user. A user LaunchAgent does not prove unattended recovery before login after a whole-host reboot. Verify that separately on the selected host; do not install a privileged daemon as a shortcut.

On a Linux host, a reviewed systemd timer or cron job can invoke the same `run CONFIG_FILE` command with an explicit Node path and Docker-capable account. Provision only one scheduler for each deployment and backup directory.

## Failure and recovery

Each successful directory includes the existing manifest and database/attachment hashes. Old backups remain untouched. `scheduled-status.json` records the latest attempt and preserves the last successful backup reference after failure. Partial output is retained for diagnosis. Logs suppress command stderr and thrown diagnostics that could contain sensitive configuration.

The wrapper's `.scheduled-backup.lock` and the underlying deployment's `.local/backup.lock` prevent overlapping jobs. A crash lock is never stolen automatically. If status remains running or future jobs fail, check for an active backup process and the server's readiness before manually clearing a stale lock. Inspect any partial backup; never promote it to a success without checksum and restore verification. A host crash can leave the server stopped and requires operator recovery.

Restore a completed backup into a **new dedicated deployment and empty database volume**, using the exact recorded image. Follow [versioned self-hosting](self-hosting.md). Never restore over newer owner messages. The disposable CI drill now creates its backup through the scheduled wrapper and checks restored messages, attachment bytes, checksum rejection and restart persistence.

Production backups contain private conversations and push-subscription capabilities. Agree an operator-controlled independent destination before transferring them. A backup on the same disk is insufficient for host/disk loss. Keep credentials and VAPID files in a separate protected secret backup. Retention and deletion must be explicitly configured later; this wrapper intentionally retains all completed copies.
