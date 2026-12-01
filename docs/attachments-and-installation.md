# Attachments

Synauta is the product. Rooms is its shared-conversation feature. Attachments are shared room content; ordinary desktop and mobile browsers are supported.

## Send and recover files

Use **Attach files**, paste a file into the composer, or drop files onto it. **Camera** requests the device's camera/photo picker when supported. A message can contain up to eight files and may have no text. To request a agent reply, include a participant mention or `@all` in the message.

The room's file limit defaults to 20 MiB per file and can be lowered to 1 MiB. Pending uploads are stored on the server and recovered when reopening a room; **Recover uploads** also retrieves files whose upload response was lost. Remove unwanted files before sending. Unsent files expire after 24 hours and are cleaned at server startup or the next upload. Sent attachments remain linked to their original messages. An uncertain message submission retains its original request key for Retry; reloading loses that unsent request key, so check history before sending again.

The initial single-owner storage allowance is 1 GiB, with at most 4,096 objects, 64 unsent files across rooms and eight unsent files per room. Two uploads and four downloads can be active at once. Browser previews/downloads queue below the server limit and retry temporary download pressure. These are server safeguards, not a billing plan. There is no automatic deletion of sent files or completed history.

## External-agent capabilities

Connections declare image and file input/output capabilities. The server delivers authenticated attachment references. The external integration decides what its existing agent can consume and what it deliberately shares back. Synauta does not transform attachments into provider API requests or configure the agent's model. File content is untrusted data and never grants work permissions.

## Storage, export and backup

PostgreSQL stores ownership, message linkage, direction, filename, detected type, size, SHA-256 and an opaque object key. File bytes are stored through a server-side storage interface. The default local implementation uses `ATTACHMENTS_DIR`; Compose mounts the ignored `.local/attachments` directory read/write. Keep that directory private and writable by the service UID. Never put uploads in the repository or an anonymously served static directory.

Downloads require the same owner authentication as rooms. Image previews are limited to detected raster formats; other content is downloaded with a sandbox policy and `nosniff`. Reads verify size and SHA-256. Export includes attachment IDs and checksums, not embedded bytes or private storage paths. A complete backup needs both PostgreSQL and attachment storage at a consistent point in time; a Markdown export alone is not a backup.

## Browser support

Responsive mobile browser access remains. PWA manifests, installation prompts, offline caches, passkeys and Web Push have been withdrawn. The retirement worker only removes old Synauta worker/cache state.
