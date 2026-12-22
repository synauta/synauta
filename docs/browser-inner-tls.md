# Inner TLS proof for live browser operation

**Live use remains disabled.** [ADR-0021](adr/0021-live-browser-operation.md)
requires a trusted viewer and a protected broker. This standalone module in
`tools/inner` has no product entry point, feature flag, connector dependency,
network listener, browser automation adapter or credentials. Its test page
only exchanges synthetic bytes with a one-shot native test process. The
Playwright driver launches disposable test engines. No controlled user
browser is involved.

## Library and trust review

Both endpoints use Go 1.26.12 [crypto/tls](https://pkg.go.dev/crypto/tls)
over `net.Pipe`. The viewer runs the js/wasm build in a dedicated Worker.
The native process uses the same Go package. No third-party Go modules or
custom cryptography are involved. Keep the compiler, standard library and
Wasm runtime together on a supported patched release. See Go's
[review process](https://go.dev/doc/contribute),
[security maintenance policy](https://go.dev/security/policy) and
[release history](https://go.dev/doc/devel/release).
The test build copies the Go license with its runtime into ignored output.

Reviewed the TLS configuration and Go's stream handshake paths
(`handshake_client_tls13.go` and `handshake_server_tls13.go`). Both ends
limit TLS to 1.3, X25519 ephemeral exchange and ALPN `synauta-live/1`.
No client session cache, tickets, key log, QUIC or 0-RTT path. The server
rejects early data on stream connections. Both reject resumed state.
Go handles entropy, transcript verification, CertificateVerify, record
authentication and nonce management. The browser requires a secure context,
Web Crypto randomness, Worker support, streaming Wasm compilation and CSP
permission for Wasm. Failure ends the attempt.

Each Run generates a new ECDSA P-256 key and short-lived single-role
certificate. Only the SHA-256 digest of the exact DER leaf goes to the
control callback. The viewer disables default DNS/CA verification
(`InsecureSkipVerify`) because these are per-open pinned identities.
The broker requires a client certificate. Both **require** VerifyConnection
to match the one expected leaf, role-specific extended usage, signing usage,
validity and negotiation parameters. Public roots and connector assertions
cannot establish trust. Never remove that callback or accept pins from the
forwarder. Compromised control service or delivered viewer code can still
substitute keys or copy input.

## Interface and lifetime

1. The endpoint owns a memory pipe and invokes Run once per attempt. Supply
   a cancellation context and an independent authenticated authorization
   callback. Return both pins and the same complete, canonical, nonempty
   grant bytes (up to 4096 bytes) from trusted control. Include all ADR
   bindings, including room, target, session, version, lease and generation.
   The callback must enforce validity and single use and abort on cancellation.
   Authorization and revocation belong to the next work item.
2. After TLS authentication the viewer offers the viewer pin, broker pin
   and grant bytes inside TLS. The broker compares all bytes and echoes
   its binding. The viewer compares and confirms. The broker verifies
   confirmation. No application callback runs before the local checks pass.
3. Inside TLS each message has a one-byte kind, big-endian uint64 sequence,
   big-endian uint32 length and body. Offer, accept and confirm use kinds
   1–3 and sequence zero. Payload kind 4 starts at one independently per
   direction. Empty, oversized, out-of-order and wrong-phase messages abort.
   One reader and one writer may run concurrently. Clear received buffers.
   The 256 KiB message ceiling does not replace the tighter input, age,
   queue and rate checks required at stream integration.
4. Cancel on any loss of authority or lifecycle exit. Run invalidates the
   session, closes the underlying pipe to interrupt blocked I/O and drops
   TLS references. It clears temporary binding and packet buffers. Failure
   never retries. The page terminates its Worker on hide, exit, timeout,
   failure or completion. The native test process exits after one attempt.
   The managed heap, browser, OS and hardware cannot promise physical
   erasure. Keep process isolation, no-dump policy and storage controls
   as deployment gates.

The driver intercepts only a synthetic HTTPS origin, with no-store,
same-origin opener isolation, framing denied, no service workers and a
restrictive CSP for both page and Worker. The trusted fixture exchanges pins
through separate browser callbacks and broker descriptors 3 and 4.
The simulated forwarding path sees only TLS bytes on stdin/stdout.
The driver models **both** paths for testing. Never give a real connector
access to that driver, control channel, Worker, browser or broker process.

## Reproduction

From `tools/inner` with Go 1.26.12, Node and a disposable Playwright install
on a supported test host, run

```sh
go vet ./...
GOOS=js GOARCH=wasm go vet ./viewer
go test -race -count=3 ./...
sh build.sh
p=$(mktemp -d)
npm install --prefix "$p" --ignore-scripts --no-audit --no-fund playwright@1.62.1
"$p/node_modules/.bin/playwright" install chromium webkit
NODE_PATH="$p/node_modules" node browser.cjs
```

Run these checks separately from pnpm. No Go or browser binary is added to
the application bundle. With govulncheck v1.11.0, both `govulncheck ./...`
and `GOOS=js GOARCH=wasm govulncheck ./viewer` reported no known
vulnerabilities using the 2026-12-16 Go database. These results cover
known advisories. Independent security review of this integration is pending.

## Synthetic observations

| Test | Expected and observed |
| --- | --- |
| Desktop Chromium 151.0.7922.34, 1280 × 720 | Worker sent input, verified a 57,344-byte pattern and returned an acknowledgement verified by the broker. |
| Chromium, Pixel 7 emulation, 412 × 839 | Same round trip passed. Substituting a broker pin failed at the viewer and broker. |
| WebKit 26.5, iPhone 15 emulation, 393 × 659 | Same round trip passed. Changing a byte in the encrypted frame failed at both ends. |
| Forwarding inspection | Both directions parsed as TLS records with only handshake and compatibility records before ciphertext. Neither pin, grant marker, input marker nor pixel marker appeared. No page console events or unexpected requests. Public handshake fields, sizes, direction and timing remain visible. |
| Native paired tests | Fresh pins across attempts. Refused either substituted pin, wrong signing key, wrong role on either side, missing client certificate, TLS 1.2, wrong ALPN, empty or swapped grant, early payload and missing confirmation. |
| Record and exit tests | Refused modified, replayed and malformed records, wrong phase or sequence, oversize send, cancellation and reuse after return. Race detector passed three runs. |

On the test host the stripped Wasm was 8,089,849 bytes. Total HTML, page,
Worker, Go runtime and Wasm were 8,108,498 bytes raw and 2,154,285 bytes
with each resource gzipped separately at level 9. This is a significant
on-demand transfer. No production loading strategy has been enabled.

## Open evidence for item 17

Both phone profiles used desktop engines. Emulation covers the current
review. At the integrated transport gate, repeat the exchange on an
authorized physical phone before claiming phone support. Use an isolated,
fresh test browser with the same intercepted resources, native peer and
control separation. Record OS, browser, transfer size, startup and memory
behavior. Verify input, frame, acknowledgement, substituted pin, corrupted
frame and background termination. Never attach to a user's existing session.
The integrated gate also needs real supervisor isolation, trusted grant
issuance, bounded WSS forwarding, lifecycle enforcement and leakage checks
against actual intermediaries and storage sinks. No production logs,
recordings or live data were used in this proof.
