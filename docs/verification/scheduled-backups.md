# Scheduled-backup verification

Historical record: model/SDK execution and passkey/PWA/push assumptions are superseded by [ADR-0008](../adr/0008-external-agent-ownership.md). This record is not current setup guidance or proof of existing-agent integration.
Status: generic scheduling tools prepared; hosted scheduling, independent transfer and physical-host reboot acceptance remain pending.

The new wrapper is exercised by the existing disposable container recovery drill. It creates a consistent database/attachment backup, records success, restores into a new project and volume, verifies the original message and attachment bytes, rejects a corrupted checksum and an existing restore target, and verifies persistence after restart. It does not read an operator deployment or use its credentials.

Six additional Node tests cover private configuration and overlapping/symlink paths; unique non-overwriting backups; failure status preserving the last good backup; concurrent and crash lock refusal; shell-free XML-safe job arguments and distinct project labels; and non-mutating checks with non-overwriting plist generation.

GPT-6.1 Sol independently reviewed the scheduling change. The review identified a collision when underscores in Compose project names were converted to hyphens in launchd labels. The generator now preserves exact project identity and a regression covers both names.

Complete the following on the chosen production host before closing v0.1's nightly-backup acceptance:

1. Agree the local maintenance time, independent destination, retention and alerting owner.
2. Install only reviewed release tooling, generate and inspect the private configuration/job, then explicitly activate the schedule.
3. Confirm a real scheduled invocation finishes, returns the source to readiness and produces current status. Verify the independent copy's hashes through the approved transfer path.
4. Restore that job's backup into a new isolated instance and compare messages, attachments and authorization behavior without redirecting production traffic.
5. Reboot the host in an agreed window; verify Docker, Synauta and the scheduler recover. A user LaunchAgent or Compose restart policy alone is not evidence of this result.

No production job, retention deletion or transfer is authorized or implied by the test results. Secrets, topology and actual backup contents stay out of the public repository.

## Recorded implementation evidence

The current-source local image passes the real scheduled backup/restore drill: backup plus source readiness, loss of the disposable source, restore into a new empty volume, exact message and attachment recovery, checksum rejection, overwrite refusal and restart persistence. Only generated synthetic projects and volumes are removed by the drill.

The run passes 55 unit tests, 51 PostgreSQL tests, 49 Node tests, eight Python tests and five SDK spike tests, plus build, strict typecheck and lint/public-boundary checks. Six filesystem/configuration/generator tests also pass under Node 26.13.0 in a separate macOS development environment; the application baseline and full container drill remain Node 24.22.1. This does not certify a production Docker backup under a different runtime.

The real macOS drill exposed a `/var` versus `/private/var` mount-path mismatch. Canonical paths still check storage separation, while the wrapper preserves the operator's deployment path spelling for exact running-mount checks. Symlink CLI entry and actual generator label regressions cover these cases. Independent review rechecked these fixes and the disposable source-loss drill without finding another high-confidence blocker.
