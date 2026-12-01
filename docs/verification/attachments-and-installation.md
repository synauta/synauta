# Attachment and installation verification

Historical record: model/SDK execution and passkey/PWA/push assumptions are superseded by [ADR-0008](../adr/0008-external-agent-ownership.md). This record is not current setup guidance or proof of existing-agent integration.
Scope: attachment input, recoverable uploads and installable-app preparation on top of the authentication increment. The product is named Synauta; Rooms remains its shared-conversation feature. This does not claim completion of remote-device acceptance or authorize a release.

## Automated checks

Passed locally: 44 unit tests, 39 real PostgreSQL tests, 28 legacy Node tests, eight Python tests and five offline SDK tests (124 total); typecheck/build, lint, public-content checks and implementation-boundary checks. The production Docker image builds with the manifest, icons and service worker included.

Coverage includes streamed size enforcement, storage paths, immutable checksums, owner/room isolation, concurrent quota reservations, atomic message linkage, idempotent replay, restart recovery, runtime expiry of unsent files, retained sent files, pending-list ownership, bounded downloads and the browser download queue. Model-context tests verify actual image parts, UTF-8 contents, unsupported-file notices and metadata-only snapshots. Service-worker tests verify private/API/file paths bypass caching, offline navigation returns only the public page and installation icon dimensions match the manifest.

## Live and browser checks

A bounded test used two real models through an existing compatible gateway. Both independently identified the same four-tile synthetic image and recovered a verification word from a synthetic text file; the second model also saw the first reply. Credentials, gateway details and transcripts remain in ignored local evidence.

Browser checks passed login, authenticated image preview, history reload, recovery of eight server-uploaded pending images, sending those images, all eight lazy previews and an empty pending list after commit. A 390-pixel viewport had no horizontal overflow. The public offline page appeared when the isolated preview service was unavailable.

The automated file chooser did not complete in the available browser control surface, so actual picker/paste/camera upload gestures remain a manual device check. The authenticated raw upload/download API is covered by integration tests and the pending-image browser fixture was created through HTTP. The download button was exercised, but browser-to-disk completion was not independently confirmed. No browser capture or private deployment setting is committed.

## Independent review

GPT-6.1 Sol reviewed the implementation independently. Two findings were fixed and re-reviewed: abandoned uploads could consume pending quota after a reload, and simultaneous image previews could fail permanently under download throttling. The final review found no remaining high-confidence blocker.

## Remaining acceptance

- Actual phone camera/photo picker, clipboard/drop gestures and saved downloads.
- Installed-app behavior on the final HTTPS hostname and physical mobile devices.
- Real GitHub OAuth callback and passkey enrollment/login on that hostname.
- Versioned remote deployment, consistent database/object backup and restore.

Push notifications, native agent runners, generated file output and document parsing beyond UTF-8 text are later work. No production deployment, merge, tag or registry publication is performed by this increment.
