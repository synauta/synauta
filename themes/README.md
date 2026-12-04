# Synauta identity theme

The optional `synauta` theme brings Synauta branding and sign-in instructions to
Keycloak 26.8.0. It extends the installed `keycloak` login theme and `keycloak.v3`
account theme. It is part of the public product source, not a separate npm package
or a private hosted implementation. First-party code uses AGPL-3.0-only; retained
upstream template portions use Apache-2.0. See `synauta/NOTICE` and license files.

## Install

1. Copy the complete `synauta` directory into `/opt/keycloak/themes/synauta`, or
   mount it read-only there in your deployment. Keep the theme source outside
   generated containers so it survives recreation. Do not overwrite bundled themes.
2. In your dedicated realm's **Realm settings → Themes**, select `synauta` for
   **Login theme** and **Account theme**. Leave the admin theme and other realms
   unchanged. Keep the realm display name `Synauta` and product language English.
3. Set `logoUrl` in the deployed copy of `account/theme.properties` to your
   application's HTTPS origin. This makes the brand link return to your app.
   This is deployment configuration; do not put your hosting topology in public
   source. Include the same customization when reinstalling the theme.
4. Configure Synauta's optional OIDC `accountUrl` as described in the
   [authentication guide](../docs/multi-user-authentication.md).

Use normal production theme caching. If your deployment requires recreating a
shared identity container to add a mount, plan that restart for all affected
applications. Back up configuration and record the old theme selection first.
Rollback selects the previous realm themes and removes `accountUrl`; it does not
remove user identities, linked providers or application data.

## User flow

- **Account settings** opens the sign-in methods page from the workspace sidebar.
- **Connect** starts the selected provider's authentication. Existing-account
  confirmation explains that rooms and agents remain in one account.
- When asked to verify an existing account, the available provider buttons appear
  before the optional password form, in both visual and keyboard order. The
  password form opens automatically on password errors and remains directly
  available on password-only installations.
- The account console lists connected and available sign-in methods. GitHub and
  Google both need to appear connected before testing each sign-in separately.

The theme changes presentation only. It preserves Keycloak form actions, flow
tokens, error messages, provider URLs and account-linking verification. It does
not alter profile requirements, create passwords, grant access or merge users.

## Verification and upgrades

Run `pnpm test:identity` to render the theme with the pinned Keycloak image and
exercise existing code/PKCE/identity checks. Preview with disposable accounts,
including a provider-linked account without a local password. Check narrow and
wide screens, keyboard access, errors, profile completion and account linking.
Never use production cookies or provider secrets in fixtures.

Only two login templates are overridden. When upgrading Keycloak, compare them
against that release's `base/login/login.ftl` and
`base/login/login-idp-link-confirm.ftl`, then rerun identity checks. Account-console
behavior is inherited; only its properties, messages and CSS are customized.
