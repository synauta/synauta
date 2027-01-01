# ADR-0013: Personal workspaces and brokered sign-in

Status: Scope approved by the owner on 2026-12-03; implementation under review.

## Context

The owner wants to invite friends to use Synauta. Each person initially has their
own rooms and agents. Shared rooms between people are deferred. The owner expects
GitHub and Google login through Keycloak. The existing deployment accepts one
GitHub owner and constructs every service with the bootstrap owner's identity.
Adding more accepted logins to that deployment would grant the existing owner's
data and agent authority to those users.

## Decision

- Keep one server and PostgreSQL database, with a distinct durable owner for each
  admitted identity. Rooms, agents, connections, attachments, tasks and schedules
  remain scoped to that owner. There are no shared-room membership roles yet.
- Identify users by the verified OIDC issuer and subject. Do not associate accounts
  by email, display name, browser input or the order in which people sign in.
- Configure a Keycloak realm with GitHub and Google providers. The public product
  implements OIDC using `openid-client`; no official hosted endpoint is required.
  Single-owner GitHub and local owner-key installations remain available.
- Require an explicitly granted client role in the signed ID token before
  enrolling a user. This is an operator-managed invited pilot, not public signup.
  Do not grant the access role by default or automatically link broker accounts
  by matching email addresses. Linking providers must verify the existing account.
- Map an explicitly configured `bootstrapSubject` to the existing bootstrap
  owner. Preserve its rooms, history, attachment storage keys and runner tokens.
  A conflicting or changed mapping fails instead of reassigning ownership.
- Select the owner from the authenticated browser session, runner credential or
  pairing secret before entering owner-scoped routes. Browser input never selects
  an owner. The legacy owner bearer remains limited to the bootstrap owner.
- Give each active workspace its own service instances, stream limits, transient
  drafts and upload controls. Dispatch scheduled maintenance across durable owners
  even if they have no signed-in browser or resident request context.
- Maintain existing agent capabilities and permissions. These changes do not
  obtain model credentials, agent profiles, SSH keys or repository permissions.

## Boundaries and rollout

This is an additional prerequisite for an invited hosted pilot, alongside the
existing M1-M4 collaboration work. It does not replace those milestones or claim
that the current live deployment has multi-user login.

The public repository contains the generic implementation, configuration examples,
migration, tests and documentation. Hostnames, deployment paths, exact identity
mapping, provider registrations and rollout records belong in private operations.
Secrets belong in neither repository.

The local session remains memory-backed with a fifteen-minute access window and
an eight-hour absolute lifetime. OIDC tokens are verified and discarded. Backchannel
logout and continuous role revalidation are not implemented. Operators must account
for that window when withdrawing pilot access; a server restart revokes all local
browser sessions. Agent connection revocation is a separate operation.

Before activation: independently review the implementation, exercise two isolated
accounts against a real realm, verify the existing-owner mapping and runner
continuity, and retain a database/attachment backup plus the old login configuration.
No Google or GitHub credential is part of source control.

## Operator entry for trial admission

The owner requested an in-product approval entry on 2026-12-05. The owner subsequently clarified that admission belongs in a platform console,
not a workspace popup. The optional, separately deployed platform console implements the existing explicit role grant; it does not replace
this decision with a local allowlist or automatic enrollment. Only the bootstrap
operator's console browser may review identities and grant/revoke the configured
non-composite role through a dedicated, narrowly scoped Keycloak service account.
Ordinary owners and agent tokens cannot administer trial access. It cannot change
the operator, service accounts, profiles, credentials or identity linking. See
[configuration and revocation limits](../trial-access.md).

The console reuses the existing server image and brokered identity, but runs as a
separate process with a dedicated origin and session store. It exposes no rooms,
runners or attachments and needs no workspace database. The workspace app exposes
no admission API. Operator authority requires the exact configured issuer and
bootstrap subject, not merely an admitted workspace role.
