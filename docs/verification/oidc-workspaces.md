# OIDC and personal workspace verification

Historical implementation evidence. For the subsequent authorized publication and hosted activation, see [0.2.0-rc.1 release verification](v0.2.0-rc.1-release.md). Real-agent and real-provider acceptance remain separate.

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

The added `pnpm test:identity` harness passed both end-to-end protocol tests on
Node 24.22.1 and Node 26.13.0 with disposable real Keycloak 26.8.0 and PostgreSQL
18.7. Its HTTPS discovery, authorization-code/PKCE exchange, ID-token signatures
and role claims use the actual provider implementation. The realm frontend URL
overrides a different fixed server hostname; discovery, login and token endpoints
remain on the expected realm origin.

Two admitted synthetic users receive isolated workspaces; an uninvited user is
denied. Existing bootstrap rooms and runner credentials survive OIDC enrollment,
and switching accounts revokes the initiating local session. A scheduled task
runs through the workspace router using the ACP fixture, reports progress,
publishes a report, hands it to another participant and reaches owner acceptance.
Only its owner can download the report. The fixture schedules and final acceptance
are set through store methods; this is not browser UI acceptance. No installed
user agent is invoked. Temporary services and TLS material are removed afterward.

The first run's collaboration assertion mistakenly selected the newest child task
after execution. Selecting the parent before execution fixed that test; no product
change was needed. Typecheck, lint, license/inventory checks and whitespace checks
passed. GPT-6.1 Sol independently reviewed the harness, tests and CI addition with
no blockers. CI now includes a separate `identity-integration` job.

Remote CI is recorded by the PR, not implied by local results. Real GitHub and
Google broker consent/linking, the verified operator subject and two-real-account
browser acceptance remain deployment gates. Disposable provider acceptance is not
production cutover evidence. No production service, account mapping or login
configuration was changed. A local session can outlive role removal for up to
eight hours; this limitation is explicit in the deployment guide.

## Release preflight backup regression

Release preflight found that `docker compose start --wait server` could fail after
an upgrade removed the one-shot migration container, leaving the server stopped
after an otherwise complete backup. Recovery now uses `up -d --no-deps --wait`
for the verified server alone. The deployment regression explicitly removes the
migration container before backup and verifies it remains absent after recovery.
The isolated Docker test passed with the published M1 image: scheduled backup,
source readiness, restore into an empty volume, message and attachment equality,
checksum rejection, overwrite refusal and restart persistence. GPT-6.1 Sol
independently reviewed the change and regression with no blockers.
