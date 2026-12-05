# Approve trial access

An optional **Trial access** entry in the Synauta sidebar lets the configured
service operator admit people who have already signed in with GitHub or Google.
It manages the existing Keycloak client role required by
[personal workspaces](multi-user-authentication.md). It does not enable public
registration, share rooms, link identities or approve agent tool operations.

## Use the page

1. Ask the person to sign in once. If they do not have access, the login page
   explains that their identity was verified but trial access needs approval.
2. Open **Trial access**, search for their account and review its name, email,
   sign-in providers and **Account identity**. Confirm the person through your
   existing contact channel; an email or display name is not proof of identity.
3. Choose **Approve access**, then **Confirm approval** beside that account.
4. Ask the person to sign in again. Their workspace starts empty and is separate
   from yours. Check isolation with a real second account before wider admission.

Only the bootstrap operator's authenticated browser can use this page or its
API. Ordinary workspace owners and agent/legacy bearer credentials cannot. The
operator account and service accounts cannot be changed here. Disabled accounts
cannot be admitted; inherited roles must be managed in the identity service.
An existing direct grant can still be revoked after an account is disabled or
unlinked from its provider.

**Revoke access** blocks new sign-ins after confirmation. Existing browser
sessions may remain active for up to eight hours. This is not an emergency account
shutdown: agents, running work, schedules and saved data remain. A server restart
ends all local browser sessions; connection revocation is a separate operation.

If the page says a change is unconfirmed, refresh and inspect the account before
trying again. It does not silently repeat a write. A changed account snapshot
requires a fresh review. Provider-side changes by another administrator are not
transactionally locked with Synauta; the identity service remains authoritative.

## Configure the identity connection

Leave this feature unconfigured to retain the existing login behavior. To enable
it, create a **separate confidential service-account client** in the same realm
as the application's OIDC client. Enable client authentication and service
accounts only. Disable browser, implicit and password-grant flows. Do not give
it `realm-admin`, `manage-users`, `manage-clients` or equivalent broad roles, and
do not reuse the application's OIDC secret or bootstrap administrator credential.

With Keycloak 26.8.0 fine-grained admin permissions enabled, create a user policy
for this service-account user and scope permissions to:

| Resource | Scope | Resource selection |
| --- | --- | --- |
| Users | `view` | Users in this realm |
| Users | `map-roles` | Users in this realm |
| Clients | `view` | Only the Synauta OIDC client |
| Roles | `map-role` | Only that client's non-composite `synauta-user` role |

Both user role-mapping and the specific role mapping permission are required.
Reading the application client also allows reading its role names; it must not
allow assigning other roles. Keep the access role out of default roles and
composites. Enable Keycloak admin-event auditing for role changes; do not include
request representations containing secrets. The isolated identity test verifies
the permission combination and rejects profile/password/client writes, assignment
of another role and access to an adjacent realm.

Add `trialAccess` inside the private auth JSON's existing `oidc` object:

```json
{
  "serverUrl": "https://identity-admin.example.invalid",
  "realm": "synauta",
  "serviceClientId": "synauta-trial-access",
  "serviceClientSecretFile": "trial-access-secret",
  "targetClientUuid": "00000000-0000-4000-8000-000000000001"
}
```

Replace the example UUID with the **internal UUID of the existing OIDC client**,
not its client ID or a user UUID. The configured realm must match the issuer path.
The service URL is an origin, without a trailing slash or path; it must be
reachable from the Synauta server and should use a private administration route.
Do not expose the Keycloak admin API through the public login tunnel.

HTTPS is the default. A private container-network HTTP route requires explicit
`"allowInsecureHttp": true`; never use this for traffic over a public network.
Store the service secret in the separate file relative to the auth JSON, with
mode 0600 and its directory mode 0700. Mount it read-only into the server. Neither
secret nor real identity/deployment configuration belongs in the public repo.

The server validates the target client ID, role container and non-composite role
before use. URLs and role names cannot be supplied by the browser. There is no
general-purpose admin proxy. Responses expose a bounded account summary, not
credentials or arbitrary identity attributes. Writes require CSRF and emit
`trial_access_change` audit events with operator/target subject IDs, action and
requested/confirmed/unconfirmed phase. Retain server and identity audit logs using
the deployment's private logging policy.

## Activation and rollback

Run `pnpm typecheck`, `pnpm test` and `pnpm test:identity` before activation. The
last command uses disposable local services and synthetic users. Review the
service client's effective permissions independently, then deploy the application
and private configuration. Verify ordinary users cannot see or call the page.
Perform an explicit owner-approved trial grant; do not grant users as part of an
automatic deployment smoke check.

Removing `oidc.trialAccess` and restarting disables the UI/API. It does not undo
already-granted roles. Disable or rotate the dedicated service credential if the
integration must be withdrawn. Normal OIDC login remains configured separately.

See [Keycloak fine-grained admin permissions](https://www.keycloak.org/docs/26.8.0/server_admin/index.html#_fine_grained_permissions).
