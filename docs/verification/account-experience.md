# Account experience verification

Date: 2026-12-03 (America/Toronto). Status: reviewed implementation; not released.

The default identity pages used a different brand and presented a password form
before the provider needed to verify a linked account. This change supplies an
optional Synauta Keycloak theme, clearer linking instructions and a configurable
workspace **Account settings** link. No provider credentials, permissions,
identity mapping, profile requirements or account-linking verification change.
After owner clarification, the theme defaults to provider-only presentation;
self-hosted deployments must explicitly enable the local-password alternative.

## Automated checks

- `pnpm typecheck` and `pnpm lint`: passed, including public-content, license and
  product inventory checks with the theme files staged.
- `pnpm test`: 86 unit tests and 86 Node tests passed.
- Legacy Python unittest suite: 8 passed.
- `pnpm test:db`: 106 passed against disposable PostgreSQL.
- `pnpm test:identity`: 6 passed against the pinned Keycloak 26.8.0 container,
  including default provider-only rendering with no password/register/reset entry,
  no-provider guidance, explicitly enabled password-only and combined-provider
  modes, password-error recovery, code/PKCE verification, isolation and M1–M4.

Account URL checks reject non-HTTPS and embedded credentials, retain the link
after session refresh and omit it from unauthenticated and local-only responses.
Integration provider entries are synthetic placeholders; tests never contact
GitHub or Google or use production credentials.

## Browser verification

A separate disposable local Keycloak used synthetic GitHub and Google OIDC
providers and an account linked to GitHub with no local password. The browser
completed Google sign-in, existing-account confirmation and GitHub verification.
The account console then showed both providers linked to the same account.
The final provider-only theme was also exercised with two providers using
different synthetic emails: sign in through the linked GitHub fixture, choose
**Connect** for Google inside account settings, and verify the Google fixture.
Both appeared connected to the existing account without a local Synauta password.

Visual checks confirmed the existing Synauta mark, mixed-case name, consistent
colors and sign-in instructions on login and account pages. The default login
showed only GitHub and Google. Earlier password-enabled checks verified keyboard
focus began at the first provider and could expand the alternative. The account
console used **Sign-in methods**, **Connected sign-in methods** and **Connect** /
**Disconnect** labels. The disposable preview was removed after verification.

## Independent review and limits

GPT-6.1 Sol independently reviewed the public implementation and private rollout
plan read-only and reported no blocking findings. It checked preserved form
actions, flow fields, escaping, provider URLs, password fallback, license notices
and the shared-service rollout boundary. It did not rerun tests or access hosted
accounts. CI results belong to the associated pull request.
The follow-up review covered provider-only defaults, explicit password opt-in and
new integration cases; its documentation wording correction was addressed.

Synthetic provider linking is not acceptance of real upstream consent screens or
a hosted deployment. A deployed trial must separately verify each real provider
returns to the same original workspace. Shared Keycloak mounting/recreation,
environment-specific URLs and rollout evidence belong in private operations.
The theme adds no separately published npm package or runner version.
