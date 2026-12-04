# Account experience verification

Date: 2026-12-03 (America/Toronto). Status: reviewed implementation; not released.

The default identity pages used a different brand and presented a password form
before the provider needed to verify a linked account. This change supplies an
optional Synauta Keycloak theme, clearer linking instructions and a configurable
workspace **Account settings** link. No provider credentials, permissions,
identity mapping, profile requirements or account-linking verification change.

## Automated checks

- `pnpm typecheck` and `pnpm lint`: passed, including public-content, license and
  product inventory checks with the theme files staged.
- `pnpm test`: 86 unit tests and 86 Node tests passed.
- Legacy Python unittest suite: 8 passed.
- `pnpm test:db`: 106 passed against disposable PostgreSQL.
- `pnpm test:identity`: 3 passed against the pinned Keycloak 26.8.0 container,
  including provider-first rendering, closed password fallback, expansion after
  invalid credentials, code/PKCE verification, workspace isolation and M1–M4.

Account URL checks reject non-HTTPS and embedded credentials, retain the link
after session refresh and omit it from unauthenticated and local-only responses.
Integration provider entries are synthetic placeholders; tests never contact
GitHub or Google or use production credentials.

## Browser verification

A separate disposable local Keycloak used synthetic GitHub and Google OIDC
providers and an account linked to GitHub with no local password. The browser
completed Google sign-in, existing-account confirmation and GitHub verification.
The account console then showed both providers linked to the same account.

Visual checks confirmed the existing Synauta mark, mixed-case name, consistent
colors and sign-in instructions on login and account pages. Keyboard focus began
at the first provider and could expand the optional password form. The account
console used **Sign-in methods**, **Connected sign-in methods** and **Connect** /
**Disconnect** labels. The disposable preview was removed after verification.

## Independent review and limits

GPT-6.1 Sol independently reviewed the public implementation and private rollout
plan read-only and reported no blocking findings. It checked preserved form
actions, flow fields, escaping, provider URLs, password fallback, license notices
and the shared-service rollout boundary. It did not rerun tests or access hosted
accounts. CI results belong to the associated pull request.

Synthetic provider linking is not acceptance of real upstream consent screens or
a hosted deployment. A deployed trial must separately verify each real provider
returns to the same original workspace. Shared Keycloak mounting/recreation,
environment-specific URLs and rollout evidence belong in private operations.
The theme adds no separately published npm package or runner version.
