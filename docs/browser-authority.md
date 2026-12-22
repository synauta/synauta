# Browser control verification

[ADR-0021](adr/0021-live-browser-operation.md) remains gated. There is no
listener in normal startup, connector capability advertisement, capture or
input delivery. This component exposes server and broker interfaces to an
isolated test harness. Nothing in a room can start them.

## Trust boundaries

* The operator runs the broker in the [protected guest](browser-broker-probe.md).
  For the authority experiment, also provision a dedicated persistent volume
  at `/var/lib/synauta-broker` owned by its isolated uid, mode 0700. Protect
  that volume across guest disposal. Never clone, snapshot or share it. Use
  `localPolicy().permitted` and `identityStore().persist` with the broker-side
  `provision` function. It creates an EC key locally and returns only its
  public key. Creation is exclusive. A separate administrator issues a client
  certificate for this key with clientAuth EKU. Keep the control service and
  operator trust roots under protected administration. Load the key only in
  the protected process. The test CA issues short-lived certificates in a
  temporary test directory. Do not use that fixture as a deployment recipe.
* The broker dials a dedicated WSS endpoint with TLS 1.3. The listener
  requires a verified client certificate, rejects resumed sessions and uses
  its exact SHA-256 leaf fingerprint. No forwarded identity headers. The
  protected operator console displays the connection, current generation,
  fingerprint and one-use, 30-second nonce. The owner supplies those values
  independently in a freshly signed-in browser. The server never offers a
  suggested fingerprint. Rotation and recovery repeat this process. An
  ordinary reconnect cannot write the pin. A changed credential rotation
  timestamp invalidates the approval, even if the runner ID was reused.
* The separate issuer uses BrowserAuth with durable sessions. A preview
  resolves current names and the signed-in account risk for display as plain
  text. Its short-lived confirmation requires another explicit Open POST.
  The controller must render the preview and require that user action in
  trusted UI. An invitation can only reference the current unanswered work
  turn. All browser actions require JSON, exact Origin, CSRF and an active
  browser session. Approval, preview, Open and acquisition require original
  authentication less than five minutes ago. Refresh does not reset it.
* The local operator policy and unique assignment supply the live capability.
  Only the pinned channel can return the new inner key, opaque profile and
  tab, acknowledge the fence, or attest successful inner proof. Registration
  by a connector establishes availability alone. Each profile must have a
  stable unique opaque UUID across all assignments and service replicas.
* PostgreSQL serializes profile reservations and bounds a workspace to one
  pending or active view. The issuer retains the preview and grant in memory.
  Route preview, Open, viewer upgrade and discard to the issuer holding the
  direct channel. Losing it requires a new Open. Database readers see a
  digest of ticket and exact binding. The random ticket goes only in the
  control response and matching socket's first message. Relay tickets must
  be separate. Pass the unchanged UTF-8 binding and exact two certificate
  pins to [inner TLS](browser-inner-tls.md). Start the broker endpoint only
  on the consumed grant. Its protected confirmation must complete before
  `Inner.prove` returns true. The server marks presence only after this
  proof. The other room receives at most busy. Identity is the owner's
  server-side display name and stable account ID.
* The broker issues two distinct challenges on each one-second service poll.
  Send only the foreground leg through the inner endpoint and the other over
  direct control. A delayed reply cannot move either deadline past three
  seconds from issuance. Check the gate at capture and injection and call
  `acceptedInput` only on confirmed local dispatch. The local indicator and
  inner endpoint receive warnings in the last 30 seconds before two minutes
  idle or ten minutes total. No automatic handback. Only the controlling
  session's explicit discard of the current lease can request verified clean
  disposal. Revocation works from another session or service replica. On
  notification loss the broker's independent deadlines still apply.
* The audit service has two bounded in-memory mirrors. Provide the same
  protected audit service to issuers. Each copy expires entries independently
  at seven days even when detached. Reads use the browser session owner.
  Keep raw mirror inspection strictly inside the security operator boundary.
  No audit table, logger, file, room event, retry job or backup serializer.
  Capacity exhaustion or either mirror failing denies opens and stops
  renewal. Revocation commits without waiting for audit. Complete process
  loss can lose the volatile record. The two test mirrors share a process
  and do not demonstrate independent infrastructure or disaster recovery.

## Reproduce

Run the repository's frozen install and typecheck before the tests. Use
Node 24.22.1 or the supported Node 26 line, OpenSSL with the req and x509
commands, and a dedicated TEST_DATABASE_URL whose database starts with
`synauta_test`. Run from the repository root.

```sh
pnpm exec tsc -p packages/acp/broker --noEmit
pnpm exec vitest run --project unit broker-policy.test.ts lease.test.ts control-audit.test.ts
pnpm exec vitest run --project database live-authority.test.ts
```

| Case | Expected observation |
| --- | --- |
| Enrollment | Untrusted client, wrong EKU, connector credential, substitution and replay fail. Fresh rotation kills pending grants. Removal and generation replacement stop leases. |
| Owner | Token, copied URL, markup, missing CSRF, foreign origin or workspace, invalid seat, instance, question, permission or target yield no target details. Answering invalidates a preview. |
| Competition | Two database pools and issuers race different rooms and devices. Two tabs race the same grant. Exactly one socket wins. Forged fields, expired grants and failed inner proof yield no viewer. A second Open cannot evict the first. |
| Liveness | Real WSS upgrade and close, distributed owner revoke, permission and audit loss clear presence. Virtual time covers late, swapped and repeated responses, clock jumps, idle, hard expiry and warnings. Discard requires explicit authorization. |
| Retention | Inspect exact audit keys, owner filter and both expiry timers. Verify that serializing the service excludes the records. Check database migrations contain only pins and reservation metadata. |

## Evidence still required before live use

The tests exercise real outer TLS and PostgreSQL with synthetic operator
isolation, assignment, indicator and an injected inner endpoint. Item 16 must
connect the actual inner stream, cancellation, warning and foreground messages,
and bounded relay. The card response and indicator callback are data for the
trusted controls, not a shipped UI. At item 17 verify real Linux access denial
and independent console approval, isolated viewer origin and trusted rendering,
physical phone, cross-host revocation timing, no late capture or input, full
clean handback, mirror isolation and seven-day deletion, backup and snapshot
exclusion, crash behavior and all leakage checks. Inspect real backup contents
and prove the controls against host dumps, swap and tracing. Keep live use
disabled until independently verified.
