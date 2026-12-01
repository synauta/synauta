# Versioned self-hosting and recovery

Use the same public Synauta artifact for private trials and hosted installations. Actual domains, host paths, provider endpoints and secrets belong in private deployment configuration. Product source is not copied into a private fork.

## Prepare a host

Requirements: Docker with Compose, Node24 and Python3.9 or newer for the generic operation tools, and a trusted TLS reverse proxy or tunnel. The supplied `deploy/compose.yaml` has no source-build fallback. It pins PostgreSQL, binds only the application to loopback and gives the database no host port. Initial memory/CPU/process limits and rotated logs isolate this deployment; measure load before changing them.

Copy `deploy/compose.yaml` into a dedicated private directory as `compose.yaml`, and copy `deploy/.env.example` as `.env`. Use a unique project name, an unused loopback port, the service UID that can read the private files, the exact HTTPS origin, and the released image **digest**, not a moving tag. Use unquoted values in this simple environment file. Run all Compose commands with an explicit project and environment file to avoid inheriting another project's settings.

Create mode0700 directories `.local/secrets`, `.local/auth`, `.local/providers` and `.local/attachments`. Generate separate 32-byte random hexadecimal database and owner API secrets, storing them as mode0600 files named `database` and `owner-token`. Configure [GitHub/passkey login](remote-authentication.md) and [private model connections](model-rooms.md), keeping referenced secret files inside their mounted directories. On remote origins, set `ownerKeyLogin:false`; do not activate a deployment with no configured owner login.

Start the immutable artifact with `docker compose --env-file .env -p PROJECT -f compose.yaml up --no-build --wait`. A proxy/Tunnel must reach the configured loopback listener. Verify unauthenticated rooms/files/exports are rejected on every routed hostname. Confirm the GitHub owner restriction, correct callback/origin, passkey scope and phone behavior before declaring the instance ready. Never route PostgreSQL or private inference gateways publicly.

## Publish an artifact

The manual **Versioned container** workflow accepts an existing `server-vX.Y.Z` or `server-vX.Y.Z-rc.N` tag. It checks that the tag's exact commit belongs to `main`, then builds `linux/amd64` and `linux/arm64`, publishes a versioned GHCR image and reports its digest. Existing version tags are refused. Configure the `container-release` environment with the desired owner review policy. Merging, tagging and dispatching publication are separate owner actions; no PR build publishes an image.

The workflow uses GitHub's ephemeral package token, not a personal token. Set public package visibility deliberately when releasing the public artifact. Verify its anonymous pull before documenting a public installation command. A failed registry lookup must be investigated before rerunning a publication; do not assume a version is unused from a network error alone.

## Take a consistent backup

```bash
node scripts/ops/backup.mjs /private/deployment /private/backups/NEW_BACKUP_NAME
```

Run from the reviewed public checkout. The backup tool requires the dedicated deployment profile, an immutable image reference and a running server matching that reference. It acquires a deployment lock, stops only that server, writes a PostgreSQL custom-format dump and flat attachment archive, records SHA-256 checksums, atomically publishes a private backup directory and restarts the server in a `finally` block. Concurrent backups are rejected. Existing backup directories are never overwritten. Failed partial backups remain private for diagnosis and are not successful backups. A process/host crash can leave the server stopped and a lock behind; verify no backup process is running before manually recovering it.

Credentials are excluded. Keep separate protected copies of `.env`, database/owner secrets, OAuth/provider configuration and referenced keys. Backups contain private content and must never enter Git. Use an independent machine or storage destination; a backup beside the database does not protect against host loss. The [scheduled-backup wrapper](scheduled-backups.md) adds unique names, overlap protection, status checks and a reviewed-only macOS job generator. Activate scheduling after checking the first successful backup. Retention is an operator decision; these tools do not automatically delete old data.

## Restore without overwriting an instance

Prepare another private directory with the same Compose template, a **new project name**, a new port, empty `.local/attachments`, separate runtime credentials and the exact backed-up image digest. For a recovery drill, use empty provider configuration to prevent accidental model calls.

```bash
node scripts/ops/restore.mjs /private/backups/BACKUP_NAME /private/new-deployment
```

Restore verifies checksums and archive contents before starting anything. It rejects existing containers, existing database volumes, external/renamed/custom-driver storage, bind mounts and alternate database initialization. The volume is created with a unique operation label and the database is checked empty before one transactional restore. Archive extraction rejects links, traversal, duplicates and oversized entries. A partial failure is preserved for inspection, never cleaned up through broad deletion.

Only the restored database starts automatically. Review login configuration, provider connections and queued work before starting the restored server: queued calls can incur charges. Then verify original message IDs and attachment checksums, login and restart persistence. Keep the original instance and newer messages intact. Switch traffic only after acceptance. An older image is not necessarily compatible with a newer schema; restoring a snapshot is a distinct recovery operation, not an automatic rollback.

Sources: [Docker production Compose](https://docs.docker.com/compose/how-tos/production/), [GitHub container publication](https://docs.github.com/en/actions/tutorials/publish-packages/publish-docker-images).
