# ADR-0023 — MCP delegated access

Approved by the owner on 2026-12-28 with automatic renewal.

## Decision

Synauta is the OAuth authorization server for its own MCP resource. The
[existing browser identity](0013-user-workspaces-and-oidc.md) determines the
owner. Clients cannot select a workspace. An MCP connection is one assistant
under Account → Access, with the same room choices, Start plans, Accept work,
Create rooms and agent and project lists. All start off. The approval page
shows the site it returns to, then the full address and the unverified client name. The owner chooses
at least one room or Create rooms. A client cannot turn a scope into a grant.

The operator switch SYNAUTA_MCP_ENABLED defaults to true since the
[security review](../verification/b4-security-review.md). Set it to false to turn
the server off. Any other value than true also does. Only an HTTPS public origin
can enable discovery, registration, consent, token exchange and /mcp.
Proxy operators must preserve Host and exclude authorization headers, bodies,
query strings, redirects and cookies from logs. The server never forwards
credentials. The only initial tool, connection_status, reports connectivity.

Use [MCP authorization](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization)
and [Streamable HTTP](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http).
[Grok Bot](https://docs.grok.com/grok-bot/mcp) supports this transport,
dynamic registration, PKCE and refresh. Use bounded dynamic registration
instead of fetching optional client ID documents from arbitrary URLs.
Public clients register with none. Confidential clients use client_secret_basic
or client_secret_post. Each client is bound to the configured resource.

## Threat model and controls

- A malicious registration can imitate a name or substitute a destination.
  Require explicit consent, an exact registered HTTPS or loopback callback,
  browser session binding, same-origin CSRF checks, no framing and no referrer.
  The server never visits a registered URL. Invalid destinations fail locally.
- A stolen authorization code lasts 60 seconds and is single-use. Redemption
  checks S256, client, redirect and resource in addition to the code. Return
  issuer and state. The pending browser request lasts five minutes.
- A stolen bearer works until rotation, expiry or revocation. Access lasts
  30 minutes. PostgreSQL stores digests of credentials. The regular API has
  no usable key for the MCP grant. Look up the current assistant on every
  request. Only the browser can edit permissions. Check open responses before
  sending, close locally on committed revocation and recheck the database
  every 250 ms for expiry and changes in another process.
- Registration, sign-in, token exchange, requests and open streams have
  separate bounds. Rate limits use the direct peer and client or grant.
  A shared proxy shares the peer budget. Reject large bodies before parsing.
  Prune expired pending requests and retire inactive clients with no grants.
  At the limit of 5,000 clients, the one unused for longest that has no grant or
  pending request makes room for a new one.
- Renewal locks the grant and checks the client, resource and current
  authorization. It replaces both tokens and moves the idle deadline to
  30 days after that renewal. It never restores previous permissions.
  Spent refresh digests remain associated with the connection. Reuse revokes
  the whole grant before returning invalid_grant. Account revocation disables
  both credentials through that same row.

## Lost responses and concurrent renewals

Clients should serialize renewal and atomically save both returned tokens.
Overlapping copies of the same request share a single rotation. A database
lock serializes concurrent workers. An overlapping transaction that began
before rotation can recover that same successor while it is current.

For a lost response, send a fresh random Idempotency-Key (16–128 URL-safe
letters, digits, dots, underscores or hyphens) on the first request and reuse
it for retries within 30 seconds. Store its digest. Reproduce the same pair
with HMAC-SHA256 keyed by the submitted high-entropy refresh token, separate
access and refresh labels and a random per-rotation salt. Verify the successor
digest. A retry grants no extra time and cannot create a second token family.
An attacker with both the old token and the retry key during this window
could recover that pair. Protect the key like the token.

After completion, an unkeyed retry is indistinguishable from stolen-token
replay. It revokes the grant, as does a different key, late retry or replay
of an older generation. Clients without retry keys should reconnect on an
ambiguous lost response. Ordinary automatic renewal needs no extra header.
