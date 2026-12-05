# Historical decision: Owner authentication for remote Rooms

Numbering correction, 2026-12-05: this superseded document originally shared the
ADR-0006 label with the public/private product-boundary decision. It is preserved
here outside the numbered series; [ADR-0006](../0006-open-core-boundary.md) retains
the canonical identifier. The original decision text below is historical, not
current deployment guidance. See the [ADR register](../README.md).

Historical record: model/SDK execution and passkey/PWA/push assumptions are superseded by [ADR-0008](../0008-external-agent-ownership.md). This record is not current setup guidance or proof of existing-agent integration.
Status: Implements the owner-requested Rooms v0.1 Rev 2 authentication requirements; deployment is pending.

Rooms remains single-owner. Passkeys are the primary interactive login; GitHub OAuth is a fallback restricted to one configured numeric GitHub user ID. GitHub usernames and email addresses do not grant ownership. The OAuth application requests no repository or account-management scopes. State is bound to a short-lived HttpOnly browser cookie, authorization codes use PKCE S256, and upstream tokens are discarded after identity verification.

Passkeys use SimpleWebAuthn, an exact relying-party host and public origin, required user verification, and single-use five-minute challenges. Enrollment and deletion require a browser session authenticated within the preceding five minutes and CSRF validation. Up to sixteen credential public keys and counters are stored on the existing owner row; no new identity or tenant table is introduced. Counter verification and changes run under that row's transaction lock. Private authenticator keys never reach the server.

Browser sessions live in bounded process memory. Access expires after fifteen minutes and can be refreshed, with exact-origin and CSRF checks, up to an absolute eight-hour deadline. Logout revokes the session immediately, including its event stream; restarting the server signs browsers out. History and passkey public metadata remain in PostgreSQL. This explicitly supports one server process; replicas require a shared session store before deployment.

Owner-key browser login is enabled by default only for loopback HTTP development. HTTPS installations disable it unless the operator explicitly enables temporary recovery in private configuration. The existing owner bearer credential remains available to the owner CLI; it is not a runner credential. Runner authentication and credential rotation remain a separate increment.

Cloudflare Tunnel transports requests and does not establish application identity. A deployment may additionally require Cloudflare Access. Its browser and machine policies, origin token validation, and any alternate hostname routes must be verified before remote activation. Access headers are not accepted as a replacement for Synauta login.

Authentication separates validated-owner operations from public per-network-peer budgets and reserves capacity for authenticated enrollment. Authenticated and unauthenticated API traffic have separate budgets. The server does not trust arbitrary forwarding headers for identity or rate-limit keys. Edge rate limiting is still required against sustained external abuse.
