# Remote authentication setup

This increment prepares application login. It does not complete the Rev 2 remote-access milestone: attachments, PWA installation, runner credentials, edge policies, real-device login and a phone-on-mobile-data trial remain to be delivered or verified. The existing local trial can continue unchanged.

## Application configuration

Set `PUBLIC_ORIGIN` to the exact browser origin, for example `https://rooms.example.invalid`, without a trailing slash. The relying-party ID is its hostname. Passkeys are tied to this hostname: a credential enrolled on `localhost` does not sign in to a remote hostname. Use `localhost` for local passkey testing; browser support for IP-address relying parties varies.

Use a GitHub OAuth App for browser identity. Set its homepage to the browser origin and its authorization callback to `<PUBLIC_ORIGIN>/auth/github/callback`. Device Flow is not used. Leave expiring tokens enabled if offered: Synauta uses the token only once to retrieve the numeric user ID and does not need refresh tokens. Do not grant repository scopes.

Find the intended owner's numeric ID through GitHub's authenticated API or public user profile API. Configure it explicitly; signing in with any other GitHub account must fail.

Create `.local/auth/auth.json` and a separate `.local/auth/github-client-secret` file, readable only by the deployment account. Neither file belongs in Git, even in a private repository:

```json
{
  "ownerKeyLogin": false,
  "github": {
    "clientId": "REPLACE_WITH_CLIENT_ID",
    "clientSecretFile": "github-client-secret",
    "ownerId": "123456"
  }
}
```

The numeric ID above is illustrative and must be replaced. Set `AUTH_CONFIG_FILE=/run/synauta-auth/auth.json` in the ignored deployment `.env` when using the generic Compose file; its read-only mount maps `.local/auth` to that path. Non-container installations may set `AUTH_CONFIG_FILE` to their private file path. Secret paths in JSON resolve relative to that JSON file. Invalid or incomplete configuration fails startup without logging credential values.

Sign in with the configured GitHub account, open **Passkeys**, name the device, and choose **Add passkey**. Device verification is handled by the browser/operating system. Credential management requires a login within five minutes. The last passkey cannot be removed when no other configured login method remains.

For recovery, the operator may temporarily set `ownerKeyLogin` to `true`, restart, and use the existing owner key while maintaining edge access restrictions. Disable it after recovery. Changing the owner key or restarting the server invalidates browser sessions. Never paste either secret into a chat, shell argument, issue, screenshot or committed file.

## Cloudflare boundary

These are separate settings:

| Setting | Purpose |
| --- | --- |
| Tunnel hostname route | Sends a hostname's traffic to the local application listener |
| Access self-hosted application | Restricts who can reach that hostname at Cloudflare |
| Synauta login | Authenticates the workspace owner inside Rooms |

Access is optional defense in depth; application login remains mandatory either way. If the operator chooses this additional gate, create an Access application for the complete browser hostname, covering all paths, with an Allow policy for the owner's exact email address. One-time PIN is sufficient for initial owner-only access; add that identity provider if it is absent. Keep the public marketing hostname outside this policy.

When using Access, a runner/API hostname needs its own non-interactive policy as well as a Synauta runner credential. Without Access, the Synauta runner credential is still mandatory. Do not expose the same server through an unprotected alternate hostname. When using Access, validate its JWT in the tunnel/origin configuration as well as applying edge policies. Keep the application listener on loopback when the tunnel runs natively on the same host. PostgreSQL must not have a public route.

A Cloudflare 403 alone does not prove an Access policy exists. Verify an unauthorized browser is rejected, the owner can complete the selected login layers, and an unauthorized machine cannot bypass them through another hostname. Do not activate a remote deployment until those checks pass.

## Session and API behavior

Sessions use HttpOnly, SameSite=Strict cookies with Secure on HTTPS. They have fifteen-minute access lifetime, CSRF-protected renewal and an eight-hour absolute lifetime. The browser renews active sessions and retries one unauthorized API request after renewal. Restart requires a fresh sign-in; PostgreSQL history survives. No login/provider secret is stored in browser local storage.

The single-process limits separate validated owner sessions (120 authentication operations per minute) from public traffic. Public metadata, flow creation and verification have separate per-connection-peer budgets (120, 60 and 120 per minute). Owner-key attempts have an additional ten-per-minute limit. API limits are 600 authenticated and sixty unauthenticated requests per minute. Client-supplied forwarding headers cannot change these keys. A native tunnel or reverse proxy shares one network peer, so configure rate limits at that trusted edge before public use. Authenticated enrollment flows have reserved capacity; anonymous flow churn cannot evict them. Eight simultaneous SSE streams remain the separate stream cap. Add edge abuse controls before public operation.

Authentication endpoints include `/auth/methods`, `/auth/session`, `/auth/refresh`, `/auth/logout`, `/auth/github/start`, `/auth/github/callback`, and the `/auth/passkeys/` registration, authentication and removal routes. OAuth uses a same-origin POST to start and a GET callback. Passkey and credential-management writes require an exact Origin; management also requires the session CSRF header.

## Sources

- [Cloudflare self-hosted Access applications](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/)
- [Cloudflare one-time PIN](https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/one-time-pin/)
- [GitHub OAuth App registration](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/creating-an-oauth-app)
- [GitHub OAuth web flow](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps)
- [SimpleWebAuthn server verification](https://simplewebauthn.dev/docs/packages/server)
