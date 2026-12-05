# Trial access verification

Date: 2026-12-05. Candidate based on the 0.2.2 D4 branch. Not yet published or
activated in the hosted service; no real user role was changed for these tests.

## Implementation boundary

- Optional bootstrap-operator browser entry; no ordinary-owner, anonymous,
  agent-token or legacy-bearer administration. Writes require CSRF and a fresh
  account snapshot. No database migration or new identity-matching rule.
- Dedicated narrowly scoped Keycloak service account. Only the configured
  non-composite client role is mutable; profile, password, client and other-role
  changes remain outside the authority of this integration.
- Read-back confirmation and explicit uncertain outcomes; no hidden write retry.
  Disabled/unlinked identities cannot be approved, but an existing direct grant
  can be revoked. Operator/service accounts and inherited grants are protected.
- The page explains existing-session limits and separate private workspaces.
  Agent tool permissions remain in the connector terminal; the status copy now
  names `synauta acp connect` instead of an unspecified agent terminal.

## Checks

- Typecheck/build and lint/public/license/inventory checks passed.
- Full unit suite: 127 passed before the final revocation regression; final
  targeted config/API suite: 13 passed including the new regression.
- Node CLI/policy tests: 87 passed. Python legacy tests: 8 passed.
- Dedicated disposable PostgreSQL suite: 154 passed.
- Disposable Keycloak 26.8.0 / PostgreSQL identity suite: 7 passed. Exercises
  real code/PKCE/JWKS login, narrow service-account permissions, role grant,
  isolated empty workspace, role withdrawal and rejected subsequent sign-in.
  Negative checks include unrelated-role assignment and profile/password/client
  mutation, plus adjacent-realm access. It also retains M1-M4 identity coverage.
- Chrome visual/interaction inspection of built assets using a loopback-only
  synthetic API: operator entry, inline confirmation, grant/revoke feedback,
  desktop and 390-pixel layout. No production endpoint was used. Mocked UI
  checks are distinct from the real identity integration above.

The first sandboxed unit run could not bind localhost for ACP fixtures. It was
rerun with the required local-process permissions. One existing OpenAPI assertion
caught unconfigured operator routes being advertised; registration now remains
absent when the feature is disabled, and that assertion passes.

## Independent review

GPT-6.1 Sol reviewed the public implementation and private activation preparation
read-only. Initial finding: admission eligibility also blocked revocation after
an identity was disabled or unlinked. Fixed the server gate and UI eligibility,
added both regression cases, and reran targeted tests. Re-review: **GO** for the
public change and **GO** for the private preparation documents. Production
activation is a separate owner decision. Exact-head CI is required on the PR.

## Remaining acceptance

Configure the private identity service only after deployment approval. The owner
must explicitly review and admit the waiting person, who must then sign in again.
Real two-account hosted isolation and existing-provider acceptance remain the
operator's rollout checks. Removing a role is not immediate session/agent
revocation; see [the operating limits](../trial-access.md).
