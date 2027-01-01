# Security

Do not report credentials, private transcripts, unredacted provider errors or exploitable details in a public issue. Use GitHub's private vulnerability reporting if enabled; otherwise contact a maintainer privately to arrange a secure report. Rotate exposed credentials at their issuer; deleting a file or commit alone does not revoke a credential.

Model Rooms is a single-owner development milestone. The bootstrap bearer credential protects the `/v1` API; health endpoints disclose only availability. Keep the default loopback binding. A public or remote deployment requires TLS and an approved authentication design before real rooms or participants are used. Network restrictions alone are not application authorization.

Database and owner credentials are generated locally, stored outside version control, and mounted read-only into containers. Do not paste them into logs or issues. PostgreSQL is not exposed by the reference Compose file. Backups, exports and participant content are private operational data by default.

Model inference is enabled only through provider references configured by the host administrator. The API cannot supply a URL or credential. Credentials are never included in model prompts; redirects are rejected and provider failures are replaced with fixed error codes. Token usage is recorded when available, but this milestone has no monetary budget enforcement. No runner is enabled in this milestone. Repository access must remain disabled until adapter-specific enforcement is verified. See [ADR-0005](docs/adr/0005-read-only-rooms.md).
