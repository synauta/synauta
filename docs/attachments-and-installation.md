# Attachments and installation

Synauta is the product. Rooms is its shared-conversation feature. This increment adds attachment input and an installable browser shell on top of the authentication increment; it does not complete the remote-access milestone.

## Send and recover files

Use **Attach files**, paste a file into the composer, or drop files onto it. **Camera** requests the device's camera/photo picker when supported. A message can contain up to eight files and may have no text. To request a model response, include a participant mention or `@all` in the message.

The room's file limit defaults to 20 MiB per file and can be lowered to 1 MiB. Pending uploads are stored on the server and recovered when reopening a room; **Recover uploads** also retrieves files whose upload response was lost. Remove unwanted files before sending. Unsent files expire after 24 hours and are cleaned at server startup or the next upload. Sent attachments remain linked to their original messages. An uncertain message submission retains its original request key for Retry; reloading loses that unsent request key, so check history before sending again.

The initial single-owner storage allowance is 1 GiB, with at most 4,096 objects, 64 unsent files across rooms and eight unsent files per room. Two uploads and four downloads can be active at once. Browser previews/downloads queue below the server limit and retry temporary download pressure. These are server safeguards, not a billing plan. There is no automatic deletion of sent files or completed history.

## Model capabilities

In **Model library**, enable **Images** only for a model and provider connection that support image input. Enable **UTF-8 text files** to allow text-file content. Existing registrations default to both capabilities disabled. The composer shows each enabled participant's capabilities.

PNG, JPEG, GIF and WebP images are identified from their bytes and sent as image content parts. Supported text extensions are `.txt`, `.md`, `.csv`, `.json`, `.yaml`, `.yml` and `.log`; content must also be valid UTF-8 without NUL characters. PDF, office documents, archives and other binary files remain downloadable but are not parsed for model input in this increment. Unsupported participants receive explicit attachment notices rather than fabricated file content. Model file output is not implemented.

Attachment context prioritizes the triggering message, then recent history. Each call includes at most four images, 20 MiB of file bytes and 64 KiB per text file, within a conservative input estimate. Image input uses low detail with a 4,096-token admission allowance per image; actual provider accounting can differ. Delivery notices identify omitted files and limits. File content is treated as untrusted input and never grants tool permissions.

## Storage, export and backup

PostgreSQL stores ownership, message linkage, direction, filename, detected type, size, SHA-256 and an opaque object key. File bytes are stored through a server-side storage interface. The default local implementation uses `ATTACHMENTS_DIR`; Compose mounts the ignored `.local/attachments` directory read/write. Keep that directory private and writable by the service UID. Never put uploads in the repository or an anonymously served static directory.

Downloads require the same owner authentication as rooms. Image previews are limited to detected raster formats; other content is downloaded with a sandbox policy and `nosniff`. Reads verify size and SHA-256. Export includes attachment IDs and checksums, not embedded bytes or private storage paths. A complete backup needs both PostgreSQL and attachment storage at a consistent point in time; a Markdown export alone is not a backup.

## Install Synauta

On a supported HTTPS deployment, use **Install Synauta** when offered. On iOS Safari, use Share → Add to Home Screen. The app name, icon and standalone window metadata are provided by the Web manifest. Actual browser installation remains platform-controlled and must be checked on the target device.

The service worker caches only an allowlist of public icons, versioned JavaScript/CSS assets and a public offline page. It does not cache authentication, room/API responses, transcripts, attachment bytes or model credentials. Offline navigation shows a reconnect page. Offline editing and background uploads are not implemented. Optional [Web Push notifications](notifications.md) are available when configured by the operator and enabled by the user. Downloads explicitly saved by the owner remain on that device.

Loopback origins can be used for development; accessing a plain HTTP LAN address does not provide the same PWA/passkey guarantees as the final HTTPS origin. Changing an installed app's origin also changes its session and passkey scope.
