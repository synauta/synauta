# Remote authentication setup

This guide describes the retained single-owner GitHub and explicitly configured
owner-key login modes. For the new GitHub/Google invited pilot with separate user
workspaces, see [multi-user authentication](multi-user-authentication.md).
Passkeys have been removed.

## Application configuration

Set `PUBLIC_ORIGIN` to the exact browser origin, for example `https://rooms.example.invalid`, without a trailing slash.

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

Before upgrading, verify GitHub login or explicitly enable owner-key login. A remote deployment with neither method fails startup; removing passkeys must not silently lock out the owner. Historical public-key rows are inert and no longer accepted by any endpoint.

For recovery, the operator may temporarily set `ownerKeyLogin` to `true`, restart, and use the existing owner key while maintaining edge access restrictions. Disable it after recovery. Changing the owner key ends every browser sign-in; restarting the server does not. Never paste either secret into a chat, shell argument, issue, screenshot or committed file.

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

Sessions use HttpOnly, SameSite=Strict cookies with Secure on HTTPS. They have a fifteen-minute access lifetime and CSRF-protected renewal. A sign-in lasts 30 days from its last use, never more than 90 days, and survives server restarts: PostgreSQL stores only a SHA-256 hash of the cookie. Logout, or deleting its `browser_sessions` row, ends it at the next renewal. The browser renews active sessions and retries one unauthorized API request after renewal. PostgreSQL history survives restarts. No login/provider secret is stored in browser local storage.

The single-process limits separate validated owner sessions (120 authentication operations per minute) from public traffic. Public metadata, flow creation and verification have separate per-connection-peer budgets (120, 60 and 120 per minute). Owner-key attempts have an additional ten-per-minute limit. API limits are 600 authenticated and sixty unauthenticated requests per minute. Client-supplied forwarding headers cannot change these keys. A native tunnel or reverse proxy shares one network peer, so configure rate limits at that trusted edge before public use. OAuth flows are bounded. Eight simultaneous SSE streams remain the separate stream cap. Add edge abuse controls before public operation.

Authentication endpoints include `/auth/methods`, `/auth/session`, `/auth/refresh`, `/auth/logout`, `/auth/login`, `/auth/github/start` and `/auth/github/callback`. OAuth starts with a same-origin POST and uses a GET callback. Session writes require the exact Origin and CSRF header. Passkey routes are absent.

## Sources

- [Cloudflare self-hosted Access applications](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/)
- [Cloudflare one-time PIN](https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/one-time-pin/)
- [GitHub OAuth App registration](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/creating-an-oauth-app)
- [GitHub OAuth web flow](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps)
