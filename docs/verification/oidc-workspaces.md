# OIDC and personal workspace verification

Date: 2026-12-03. Source branch: `feat/oidc-user-workspaces`, based on the reviewed
M1-M4 candidate at `6b96fba`. No version, package tag or hosted activation is
asserted by this record.

## Implementation and scope

The owner approved GitHub/Google sign-in and separate personal rooms and agents
for friends. Shared rooms between people remain deferred. ADR-0013 records the
OIDC, explicit bootstrap mapping, invited client-role enrollment and workspace
boundaries. Migration 0014 adds identity mappings; existing data and runner tokens
are preserved. Public package licenses and versions are unchanged.

## Local evidence

- TypeScript typecheck and complete server/web/connector build passed on Node
  24.22.1. ESLint, public-content, dependency-boundary, license and inventory
  checks passed.
- 84 unit tests and 86 Node operations/package-policy tests passed. The initial
  restricted run could not open loopback sockets for existing ACP fixtures; the
  rerun with local socket permission passed. One old error-message assertion was
  updated to the new provider-neutral configuration error.
- All 106 database tests passed against disposable PostgreSQL 18.7. The new
  four-test workspace suite was rerun successfully after adding a changed-cookie
  and stale-CSRF regression. Migration tests now expect 15 migrations.
- The 11 focused OIDC/configuration/browser-renewal tests passed on Node 26.13.0.
  All eight legacy Python tests passed.
- A focused request-forwarding regression passed after preserving the Node
  request environment: one synthetic network peer exhausting its authentication
  metadata allowance does not consume another peer's allowance. No database call
  is made for that public metadata request. Server build and lint passed again.
- OIDC fixtures use locally generated RSA keys and synthetic discovery/token/JWKS
  responses. They reject wrong signature, issuer, audience, expiry, nonce, state,
  absent flow binding and missing client role. They verify replay rejection and
  both provider hints without contacting a real identity provider.
- Database tests cover concurrent identity enrollment, explicit bootstrap mapping,
  mapping conflicts and enrollment caps; separate browser data; foreign-room SSE,
  message, task, export and file denial; pairing/runner routing; and scheduling for
  owners without browser contexts. Synthetic credentials and agents only.

## Independent review

GPT-6.1 Sol performed read-only review of implementation, tests and documentation.
The reviewer found a P1 account-switch issue: a cross-site callback may omit the
Strict session cookie, leaving the initiating session and SSE authorization alive.
The server-held flow now captures that initiating session and revokes it explicitly
after successful login. A regression supplies only the flow cookie on callback
and verifies the previous session and SSE authorization predicate are invalidated.
The reviewer confirmed the finding resolved, then reviewed the final API renewal
and configuration-test changes with no new blockers. The reviewer did not run
tests or access live providers or secrets.

The reviewer also checked the final request-environment forwarding fix and its
per-peer rate-limit regression, with no blocker found.

## Remaining acceptance

Remote CI is recorded by the PR, not implied by local results. A real Keycloak
realm, GitHub and Google broker login, the verified operator subject, two-account
browser acceptance, retained-owner data and existing-runner continuity remain
deployment gates. No production service, account mapping or login configuration
was changed. No real agent was invoked. A local session can outlive role removal
for up to eight hours; this limitation is explicit in the deployment guide.
