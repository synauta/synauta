# GitHub and Google sign-in for personal workspaces

This source branch adds an invited multi-user pilot. It is not a statement that a
published package or hosted deployment has activated this feature. Each person
gets private rooms, agent registrations, connections, files and tasks. Sharing a
room with another person is outside this scope.

The flow is: browser → Synauta → Keycloak → GitHub or Google → Keycloak → Synauta.
Keycloak identifies the person; Synauta authorizes their workspace. Their agents
keep their own accounts, tools, permissions and billing.

## Configure the identity provider

Run the identity service with Synauta's own deployment, as described in
[identity service](identity-service.md); do not place the realm in another
product's Keycloak. Use a dedicated realm and an OIDC confidential client, for example `synauta-web`.
Enable the authorization code flow with S256 PKCE. Set the exact client redirect
URI to `https://rooms.example.invalid/auth/oidc/callback`, replacing the example
origin. Keep RS256 ID-token signing. Do not enable implicit or password grants.

Add the GitHub and Google identity providers in that realm. Copy each provider's
**Redirect URI** from the Keycloak console into its upstream OAuth application.
These broker callbacks differ from the Synauta callback above. For example:

```text
https://auth.example.invalid/realms/synauta/broker/google/endpoint
https://auth.example.invalid/realms/synauta/broker/github/endpoint
```

The Google OAuth client is a **Web application**. Its secret is stored in Keycloak,
not in Synauta's OIDC client-secret file. The latter is a separate credential for
the `synauta-web` client. Avoid repository or agent-management scopes.

Create a client role named `synauta-user` on `synauta-web`. Map client roles into
the **ID token**, not only the access token, at
`resource_access.synauta-web.roles`. Grant the role explicitly to invited users;
do not add it to default roles. A person may authenticate with the broker before
being admitted to Synauta, but receives no workspace or data until this role is
present. The operator can grant access to their verified Keycloak user and ask
them to sign in again. Public self-registration is not required.

The optional [platform console](trial-access.md) gives the configured operator
a separate browser entry for reviewing and granting this role. It requires a separate,
narrowly scoped identity-service credential and is deployed separately from the workspace app.

Keep a broker linking flow that requires verification of an existing account.
Do not configure automatic linking merely because two providers report the same
email address. GitHub and Google map to one Synauta workspace only when they are
securely linked to the same Keycloak subject.

## Configure Synauta

Copy the existing owner's Keycloak subject from the verified realm user record.
It is not an email, GitHub username, Google subject or client ID. This explicit
mapping preserves the bootstrap workspace; no first-login ownership assignment
takes place.

Store a private auth JSON file and separate client-secret file outside Git:

```json
{
  "ownerKeyLogin": false,
  "oidc": {
    "issuer": "https://auth.example.invalid/realms/synauta",
    "clientId": "synauta-web",
    "accountUrl": "https://auth.example.invalid/realms/synauta/account/account-security/linked-accounts",
    "clientSecretFile": "oidc-client-secret",
    "bootstrapSubject": "REPLACE_WITH_VERIFIED_OWNER_SUBJECT",
    "accessRole": "synauta-user",
    "maxWorkspaces": 100,
    "providers": {"github": "github", "google": "google"}
  }
}
```

Set `AUTH_CONFIG_FILE` to this JSON and `PUBLIC_ORIGIN` to the exact browser
origin. Issuer URLs must use HTTPS without a trailing slash, credentials, query
or fragment. Provider values are the configured Keycloak aliases. The JSON's
secret-file path resolves relative to that file. Protect directories with mode
0700 and secret files with mode 0600. OIDC and direct `github` configuration are
mutually exclusive. Owner-key recovery, if explicitly enabled, accesses only the
legacy owner's workspace, not other users' data.

`accountUrl` is optional. Set it to the HTTPS account console of your identity
service to show **Account settings** in the signed-in sidebar. For Keycloak, the
example opens the sign-in methods page directly. The link opens in a new tab,
preserving the room. It does not send Synauta session tokens to that service or
link an identity by itself. Omit it for deployments without a personal account
console. URLs with embedded credentials and non-HTTPS URLs are rejected.

Use the optional [Synauta identity theme](../themes/README.md) to match the login
and account console to the product. It defaults to provider-only sign-in and
explains why an existing account must be verified when adding another provider.
Operators intentionally supporting local passwords can set
`passwordLoginEnabled=true` in the deployed login theme to show that alternative.
This controls presentation, not server-side credential verification. Keep the existing
identity verification flow; installing a theme does not grant account roles,
admit new users or automatically link matching email addresses.

Run the reviewed database migrations before starting the server. Migration 0014
adds the issuer/subject mappings without moving existing records or files. Keep
the attachment directory and owner token unchanged. Existing agent credentials
continue selecting their original owner; users do not need to re-pair simply
because browser login changes.

## Pilot acceptance and operating limits

Before configuring real accounts, run `pnpm build && pnpm test:identity` with
Docker and OpenSSL available. The integration harness creates disposable,
loopback-only Keycloak 26.8.0 and PostgreSQL 18.7 containers and a temporary HTTPS
certificate trusted only by the test process. It removes its containers, volumes
and temporary files afterward. It never imports real OAuth credentials or invokes
an installed agent. This check also runs in CI.

The check exercises real discovery, PKCE authorization codes and signed ID tokens,
two admitted identities, an uninvited identity, preserved bootstrap ownership and
runner credentials, account switching, and M1-M4 through the workspace router.
Synthetic ACP processes publish a report and pass it to a reviewer; another owner
cannot download that report. Upstream Google/GitHub consent and secure account
linking still require the operator's real-provider acceptance below.

Verify the existing owner sees their original rooms, attachments and connections.
Then admit a second account and verify both accounts can independently create a
room and pair an existing agent. A copied room, task, connection, pairing or
attachment identifier must not expose another workspace, including SSE and export.
Verify schedules still run after logout and server restart. Sign out and switch
accounts in the same browser, including an already-open second tab.

Synauta uses a local HttpOnly session, with CSRF-protected writes and renewal. A
successful OAuth callback creates fresh browser state. Tabs detect a changed
session before using API responses and reload their workspace. Provider tokens
are not persisted or returned to the browser.

The absolute local session lifetime is eight hours. Disabling a user or removing
their Keycloak role prevents a new Synauta login but does not immediately revoke
an already-issued local session. A server restart revokes all local sessions;
runner revocation is separate. Backchannel logout and general account
administration are not implemented. Trial access changes only the configured
admission role, with the same session-lifetime limits.

The default enrollment cap is 100 workspaces including the bootstrap owner. The
hard process cap is 1,000 active workspace contexts. The attachment allowance is
1 GiB per owner, so operators must plan aggregate disk capacity. These are limits,
not a capacity guarantee or a billing system. Configure trusted edge rate limits
for the expected pilot size; all users behind one proxy share its peer address.

See [ADR-0013](adr/0013-user-workspaces-and-oidc.md) and the
[single-owner setup](remote-authentication.md) for the retained alternative.

Sources: [Keycloak identity brokering](https://www.keycloak.org/docs/latest/server_admin/index.html#_identity_broker),
[Google redirect configuration](https://developers.google.com/identity/openid-connect/openid-connect),
[openid-client](https://github.com/panva/openid-client).
