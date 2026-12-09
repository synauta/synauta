# Run Synauta's identity service

[Personal workspaces](multi-user-authentication.md) and the
[platform console](trial-access.md) sign in through a Keycloak realm. Synauta
runs that Keycloak itself, with its own PostgreSQL, network and volume. It does
not share an identity service, database or container network with another
product. A partner service that Synauta offers to its users connects like any
other client, through that service's own public OAuth flow.

`deploy/identity/compose.yaml` is the template. It pins Keycloak and PostgreSQL
by digest, keeps PostgreSQL on an internal network without a host port, and
publishes nothing on the host. Keycloak listens on plain HTTP only on a named
private network. A trusted HTTPS edge on that network serves the public login
hostname, and the platform console reaches the admin API over the same network.

## Prepare a deployment

Copy `deploy/identity/compose.yaml` into a dedicated private directory and
`deploy/identity/.env.example` as `.env`. Set:

| Setting | Meaning |
| --- | --- |
| `COMPOSE_PROJECT_NAME` | A project name used only by this service |
| `IDENTITY_PUBLIC_URL` | The exact public login origin, for example `https://auth.example.invalid` |
| `IDENTITY_NETWORK` | The private network shared with the edge and console |
| `IDENTITY_THEME_DIR` | A reviewed copy of `themes/synauta` from a released commit |

Create mode 0700 directories `.local/secrets` and `.local/identity/import`.
Store a random 32-byte hexadecimal database password in
`.local/secrets/identity-database` with mode 0600. Keycloak reads it from a
Compose secret, not from its environment. An optional
`.local/identity/admin.env` may hold `KC_BOOTSTRAP_ADMIN_USERNAME` and
`KC_BOOTSTRAP_ADMIN_PASSWORD` for a temporary master-realm administrator;
remove it once a permanent administrator exists.

The public edge forwards only `/realms/<realm>/` and `/resources/` to
`http://<project>-keycloak-1:8080`, sets `X-Forwarded-Proto`, `-Host` and
`-Port`, and rejects every other path, including `/admin/`. Keycloak runs with
`--hostname-strict`, so the issuer is always `IDENTITY_PUBLIC_URL`. The console's
`trialAccess.serverUrl` uses the private container URL with
`allowInsecureHttp: true`.

```bash
docker compose --env-file .env -p PROJECT -f compose.yaml up -d --wait
```

## Move an existing realm from another Keycloak

Moving a realm with its users keeps user IDs (the OIDC `sub` that Synauta stores
as `bootstrapSubject` and workspace owner), identity-provider links, client
secrets and realm signing keys. Sessions and tokens already issued stay valid
because the keys and issuer do not change, but browser sessions held by the old
Keycloak do not move.

1. Back up the edge and console configuration that will change.
2. Export the realm from the source without stopping it. Run the **same Keycloak
   version** as a one-off container on the source database network, with the
   source's database settings in a temporary mode 0600 env file:
   `kc.sh export --dir /export --realm <realm> --users realm_file`. This only
   reads the source database. Delete the env file afterwards.
3. Start only the new database, then import into it with a one-off container:
   `docker compose ... run --rm --no-deps keycloak import --file /opt/keycloak/data/import/<realm>-realm.json`.
4. Start Keycloak. From a container on the identity network, check the realm's
   discovery issuer and that its JWKS key IDs match the source.
5. Point the edge at the new Keycloak and move the edge and console onto the
   identity network, off the source's network. Update the console's
   `trialAccess.serverUrl`.
6. Verify the public discovery issuer, a real sign-in in the workspace app and
   the console, and that no Synauta container remains on the source network.

The export file contains password hashes, identity-provider secrets, client
secrets and private signing keys. Keep it mode 0600 with the private backups,
never in Git, a chat or a ticket, and remove it from the import directory after
the import. Changes made in the source realm after the export are not carried
over; avoid admitting users or changing the realm during the move.

To roll back before the source realm is removed, restore the backed-up edge and
console files and recreate those two services. The new identity project can stay
stopped without affecting anything else.
