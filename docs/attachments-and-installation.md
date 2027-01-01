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

### S3-compatible object storage

Set `ATTACHMENT_STORAGE=s3` to keep file bytes in an S3-compatible bucket
(tested with MinIO). Settings come from the environment or from an env-format
file named by `S3_CONFIG_FILE` (mode 0600):

| Setting | Meaning |
| --- | --- |
| `S3_ENDPOINT_URL` | Origin of the storage service, such as `https://minio.example:9000` |
| `S3_BUCKET` | Bucket name |
| `S3_REGION` | Signing region; `us-east-1` for MinIO (default) |
| `S3_PREFIX` | Environment name, such as `prod`, `staging` or `dev` |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | The server's credential |
| `S3_FORCE_PATH_STYLE` | `true` (default) for `endpoint/bucket/key` addresses |

Objects are stored as
`<prefix>/workspaces/<workspace>/rooms/<room>/files/<id>`. Several environments
can share one bucket; give each a credential that can only reach its own
prefix. A room's files stay under the workspace that owns the room, whoever
uploaded them. Objects carry no filename or type, and the bucket never serves
them: browsers and connectors download through the server, which checks the
size and SHA-256 recorded in PostgreSQL, so bucket credentials never leave it.

The credential needs to read, write and delete objects
(`s3:GetObject`, `s3:PutObject`, `s3:DeleteObject`, and `s3:ListBucket` for
the prefix). With versioning on, deny `s3:DeleteObjectVersion` and expire
noncurrent versions after a few days: deletes then free space after that
period, and a compromised or faulty server cannot erase what it deleted.

To move existing files, run `node dist/storage-migrate.js` with both
`ATTACHMENTS_DIR` and the S3 settings while the server is running, then stop
the server, run it once more for files uploaded meanwhile, and start the server
with `ATTACHMENT_STORAGE=s3`. Each file is checked against its recorded SHA-256,
written and read back; files already in the bucket are skipped, so it is safe to
repeat. It reports any file it could not copy and changes nothing in the
database. Local files are kept until you remove them.

Downloads require the same owner authentication as rooms. Image previews are limited to detected raster formats; other content is downloaded with a sandbox policy and `nosniff`. Reads verify size and SHA-256. Export includes attachment IDs and checksums, not embedded bytes or private storage paths. A complete backup needs both PostgreSQL and attachment storage at a consistent point in time; a Markdown export alone is not a backup.

## Browser support

Responsive mobile browser access remains. PWA manifests, installation prompts, offline caches, passkeys and Web Push have been withdrawn. The retirement worker only removes old Synauta worker/cache state.
