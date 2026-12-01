# Remote authentication verification

Historical record: model/SDK execution and passkey/PWA/push assumptions are superseded by [ADR-0008](../adr/0008-external-agent-ownership.md). This record is not current setup guidance or proof of existing-agent integration.
Scope: authentication preparation on top of the text-only v0.0.3 Web implementation. This does not claim the Rev 2 remote-access exit criterion or authorize a release.

## Automated checks

Passed locally: 38 unit tests, 30 real PostgreSQL tests, 28 legacy Node tests, eight Python tests and five offline SDK tests; typecheck/build, lint and public-content/boundary checks. A separate Docker image builds successfully and imports the authentication runtime in a network-isolated container. The new cryptographic WebAuthn tests generate an EC authenticator key and real signatures; they do not mock signature verification. GitHub tests use synthetic HTTP responses and never access a real account.

Coverage includes owner-only enrollment, required user verification, incorrect origin/challenge/signature, one-use challenge enforcement, CSRF and recent-login checks, OAuth state/browser binding, PKCE, numeric owner-ID restriction, scope restriction, callback expiry/replay, session expiry/refresh/revocation and independent unauthenticated API throttling. PostgreSQL tests cover migration, owner isolation, concurrent counter changes and rollback.

## Browser and independent review

A synthetic local browser trial passed owner-key login, opening the passkey-management dialog and logout, with the dialog also checked at a narrow viewport. Actual operating-system credential creation is intentionally left for the owner on the final hostname; cryptographic server verification is covered by generated test proofs.

GPT-6.1 Sol independently reviewed the implementation. Anonymous quota/flow starvation and transient refresh failures signing out valid sessions were found and fixed, with regression tests. Final read-only re-review confirmed both fixes and found no remaining high-confidence blocker.

## Remaining external acceptance

- Real GitHub OAuth application and owner allowlist configuration.
- Physical-device passkey creation and login at the final HTTPS hostname.
- A deployment decision on optional Cloudflare Access; if enabled, verify browser/machine policies and origin JWT.
- Remote image-based room trial, attachment/PWA/runner increments and versioned deployment artifacts.

No production credentials, real transcripts, internal hostnames or browser captures are committed.
