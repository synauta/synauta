# ADR-0021: Live browser operation

**Status** — Design for v0.4.2 Q1. The review gate below determines acceptance.
This document defines requirements for future work. It enables no browser.

## Decision and scope

An owner can take exclusive control of one tab in an agent's existing browser
from a room question or the agent card. The isolated local browser broker needs permission
and a supported browser adapter. Encrypt **both owner input and frames end to
end** between the viewing tab and broker through a Synauta relay. A password
can also appear in pixels. Transport encryption ending at the relay would expose
both to a proxy, diagnostic capture or relay operator. Accept the additional
handshake and client library cost. Never fall back to plaintext at the relay.

[External agent ownership](0008-external-agent-ownership.md) still applies.
Synauta neither launches a browser nor imports its cookies. The
[browser tool report](../browser-use.md) describes settings only. A visible
window, MCP configuration, paused turn or screenshot folder proves neither
ownership nor exclusion. Unsupported setups keep the existing local handoff.
Tool sign-in links and connector enrollment remain separate.

## Broker identity and isolation

Assume a malicious agent controls the connector and its connection credential.
They may run as the same OS user. File mode `0600` alone cannot separate them.
The connector can disrupt availability, but its credential authorizes only
transport for this feature. It cannot nominate an endpoint, attest to a target,
acknowledge exclusion, enable input or authorize handback.

Run the broker under a separate protected OS identity or equivalent isolation.
Refuse live mode if either the agent or connector can read broker private keys,
memory or enrollment material, control its process, replace its software or
change its policy, trust store or browser adapter. Keep enrollment secrets
outside connection files, inherited environments, agent workspaces and IPC.
Require the same protection for the owner's viewer and approval session against
the agent. Check isolation before enrollment, acquisition and renewal. If it
fails or cannot be verified, stop and quarantine. A shared unrestricted account
does not qualify.

The operator enrolls the broker directly with the control service through a
protected administrative session. The broker generates its own persistent
identity key locally and proves possession over a separate authenticated TLS
channel. Require fresh owner approval matching the connection and fingerprint
shown by the protected broker console through a trusted path independent of
the connector. Pin the verified public identity per owner and connection at
the service. No automatic first-use enrollment or replacement. Rotation and
recovery require the same ceremony. Revoke affected grants and leases on pin
change, removal or connection replacement. Reconnect cannot change a pin.

## Who can take control

1. Only the computer operator may set `agents[].liveBrowser` to the JSON boolean
   `true` for that instance in the connection's private `acp.json`. Extend the
   [strict schema](../../packages/acp/src/config.ts) before advertising a distinct
   live capability. Absent, false, malformed, unreadable or unsupported means
   off. The broker reads the operator-controlled file directly. Protect it and
   its directory against writes by agent and connector. Revalidate on
   acquisition and each lease renewal. Local Stop or detected loss of permission
   revokes immediately. No room setting, project file or agent request can enable it.
2. A question is an invitation only. Require a deliberate Open after showing
   the room, agent, computer and the risk of giving that agent a signed-in site
   session. Use the [owner session](../../apps/server/src/browser-auth.ts) and
   [workspace boundary](0013-user-workspaces-and-oidc.md). Require fresh sign-in
   within five minutes at acquisition, exact allowed Origin and CSRF-checked POST.
   Resolve owner from current server state. Verify active ownership of room and
   connection, active agent seat, instance binding, connection generation,
   capability and any referenced question. Reject by default, including other
   owners, agents, copied links and stale requests. Return no target details on denial.
3. Authenticate the connector for forwarding only. Require a separate direct
   mutually authenticated broker control channel matching the current pin.
   Accept the fresh broker TLS fingerprint, target mapping and fence status
   only from that channel for this Open. Bind a random single-use
   grant (30 seconds) to owner, browser session, per-tab public key, room,
   connection generation, instance, opaque browser/profile and tab handles,
   pinned broker identity, fresh broker public key, protocol version and fresh
   lease ID. The broker
   must map those handles to the exact browser already assigned to that room
   and instance. Refuse ambiguous, shared or reassigned targets. No grant in a URL.
   Check exact viewer Origin on WebSocket upgrade, validate session and consume the
   grant atomically on the matching socket. Require inner key proof before
   treating the socket as a viewer. Limit pending opens and message
   rates per principal. Reject extra sockets, including another tab or phone of
   the same owner. Never multicast. Show the authenticated owner's display label
   and stable account identifier on the agent card and local indicator while
   watching. Derive these on the server, never from the remote page. Clear on
   close or lease loss. Other rooms see at most busy.

## Exclusion and handback

The server reserves one viewer per browser profile across rooms and replicas.
The final authority is an exclusive local broker for the entire browser and
profile, across all instances and connections. Require a private authenticated
adapter channel, isolated from agent and connector, with sole access to automation,
display and profile. No exposed debug port or alternative shell, desktop,
extension, file or screenshot access by the agent. If the harness can bypass
the broker, refuse live mode. Ordinary unrestricted local MCP tools alone do
not qualify.

| State | Required transition and enforcement |
| --- | --- |
| Available → acquiring | Reserve atomically. Broker fences every agent read and action, cancels queued commands, waits for in-flight work to finish and invalidates prior handles. Reject competing opens. On uncertainty quarantine the browser. |
| Acquiring → live | Require broker acknowledgement, current grant, mutual authentication and matching target. Only then start capture. Require explicit confirmation of the browser-reported HTTPS origin before enabling input. No agent calls, including queued retries, during the lease. |
| Live → stopped | Stop capture and injection first, invalidate epoch, close sockets, blank viewer, discard buffers and session keys. Reject late messages. Never replay uncertain input. A delivered action cannot be undone. |
| Stopped → available | Only explicit authenticated owner handback after safe cleanup releases the fence. Return a clean page with the intended site session only. Recheck the target and operator permission. Resume a waiting question separately when the owner answers. |

Use a dedicated context without preinstalled agent scripts, interceptors,
recorders, service workers or agent-controlled proxies. Reject contexts whose
history or isolation cannot be verified. On handback destroy sensitive documents,
history, form state and debug subscriptions before allowing fresh agent handles.
If isolation of intended site state is impossible, discard the context and
require a fresh start. Explain that a successful handback grants the agent use
of the signed-in account. The owner may instead end and discard the session.

Recheck active session, connection, broker pin, room and seat on each server
renewal. Use the direct broker channel for authorization, revocation and
owner handback bound to the exact lease. Ignore connector assertions.
Require fresh challenge responses from the foreground viewer over the inner
channel and authorization from the control service every second. At the broker
expire both after three seconds from challenge issuance by monotonic clock.
Reject delayed or repeated renewals. End after two minutes without accepted
owner input or ten minutes total, whichever comes first. Warn before expiry.
Frames and heartbeats never extend idle time.

Allow the owner to revoke from any authenticated session in the same workspace
without acquiring a second view. Stop on hide, page exit, logout, revocation, disconnect, clock discontinuity
or failed renewal. Blank locally on hide and signal immediately. If notification
is lost, the lease bounds remote continuation to three seconds. The broker
independently enforces deadlines before every capture and injection. On crash,
restart or partition keep the agent fenced by default. Recover through a new
owner Open with fresh authorization, epoch and keys, or discard the isolated
context. Never restore a stream from cookies, history or a renewed connection.
If safe cleanup cannot be established, keep it quarantined for local disposal.

## Transport and visibility

Use outbound WSS on both legs. Keep the grant issuer and its TLS termination
outside the data relay's trust domain. Send credentials and peer bindings only
over the control path. Use short-lived, single-use socket tickets on the relay
path, presented in the first message. Reject unrelated cookies there. Separate authenticated control from a dedicated
binary relay that carries an ordered byte stream. Follow the
[OWASP WebSocket guidance](https://cheatsheetseries.owasp.org/cheatsheets/WebSocket_Security_Cheat_Sheet.html)
for origin, authorization and resource checks. Disable WebSocket compression.
Inside that stream use a maintained, reviewed
[TLS 1.3](https://datatracker.ietf.org/doc/html/rfc8446) implementation with
mutual certificate authentication, ephemeral key exchange, no early data,
tickets or resumption. The viewing tab is the inner client, the isolated broker the
inner server. Only the broker holds the inner server private key. The
connector forwards the opaque TLS stream between relay and broker. This needs a browser-compatible library with memory I/O. Verify
compatibility and size on phones before enabling the feature.

Each inner endpoint generates a fresh in-memory session key pair per attempt. The trusted
control service exchanges public certificate fingerprints over the respective
authenticated channels and fixes both in the grant. Each endpoint pins the
exact peer and checks role and proof of possession. Exchange and compare the
grant binding inside the protected channel before any payload. Abort on mismatch,
downgrade, malformed record or unexpected sequence. Keep private keys at the
endpoints and destroy session state on every exit. No custom cipher or key
protocol. No live mode without a verified implementation.

| Phase and hop | What is exposed |
| --- | --- |
| Outer control and relay connections | TLS terminators see peer network addresses, HTTP paths, headers including Origin, user agent and control session cookie, broker public certificate or connector authorization on control requests and socket tickets on relay requests, upgrade details, direction, size, timing and duration. Network observers outside TLS see network endpoints, traffic patterns and potentially hostnames. |
| Enrollment, open and renew | Control service sees authentication and CSRF material, account and display identity, room, agent, question if used, all grant fields, public fingerprints, capabilities, challenges, deadlines, decisions and liveness. Private profile paths and site credentials are excluded. |
| Live relay in either direction | Relay sees socket mapping, lease ID, outer framing, inner TLS public handshake fields including randoms, suites and key shares, then encrypted records with lengths, times and direction. It can infer activity, approximate typing cadence and outages. No plaintext pixels, origin, URLs, key values, coordinates or inner acknowledgements from these records. |
| Local delivery | Viewer and isolated broker read live payloads. Only the broker captures frames, reports browser origins and injects input through its private adapter. The connector sees relay metadata and ciphertext only for live content. The site receives input and may keep it. Room history and agent prompts receive no stream. |
| Close | Control service sees final lease state, time and fixed reason code or timeout. Card loses viewer identity. Existing room questions remain ordinary room data. |

A compromised connector or relay can stall or drop traffic. Substituting keys on either
forwarding hop fails pinning. **Trust the authorization service and delivered viewer
code.** An active server controlling either can substitute both bindings or
serve a viewer that copies input before encryption and read or change the
session. There is no independent device pairing guarantee. Isolate the viewer
from room markup, forbid framing and third-party scripts, enforce a restrictive
content security policy and render labels as text. A stolen fresh owner session,
malicious extension, compromised host or operator can still expose the browser.
Use only trusted computers and accounts. Stop and revoke on suspected compromise.

## Input and frames

Capture only the selected tab's content viewport. Never capture the desktop,
browser chrome, other tabs, audio or native dialogs. Show verified top and
focused frame origins outside the pixels. A room message or a painted login
prompt can mislead. Require the owner to verify the destination. Reject opaque,
insecure or unknown targets. Suspend on navigation, popup or focus-origin change
until a fresh frame and confirmation. Never follow a new tab automatically.
Even an approved site can misuse credentials.

Allow only bounded pointer, scroll, navigation key and committed text events.
No script, raw debugging commands, clipboard bridge, file transfer, browser
shortcuts or arbitrary navigation commands. Bind events to lease, strictly
increasing sequence, displayed frame, document, focused target and viewport
generation. The broker must check these atomically with dispatch, including
current hit target for clicks. Reject changed targets and frames older than
one second by local capture time. Acknowledge once after dispatch. Never
resend. Cancel gestures and release held keys on suspension. A moving page
can still mislead a user within a valid frame.

- Desktop supports mouse, wheel, keyboard-only operation, visible focus and an
  escape shortcut reserved locally. Keep a labelled Stop button reachable
  outside remote focus. Announce connection, origin, error and expiry changes
  to assistive technology. Provide zoom, high contrast and non-color cues.
  Pixels carry no accessible page tree. Offer the local accessible browser
  handoff for users who need site semantics.
- Phone supports tap, drag, scroll, local pinch zoom and pan, 44 CSS pixel
  control targets and a soft keyboard with composition committed once. Keep
  Stop above the keyboard. Map through actual viewport bounds, scale and
  offsets. Reject margins. On rotation or resize cancel pending gestures and
  wait for matching geometry. Disable suggestions and autofill where supported.
  Third-party keyboards and OS app previews remain endpoint risks.
- Start at up to 1280 × 720, 8 frames/s and 2 Mbit/s of encoded frames.
  Target p95 input-to-visible-response under 500 ms on a local echo page
  at 100 ms round trip and 3 Mbit/s. At 512 kbit/s or 2% loss, reduce rate,
  size and quality, preserve control traffic and drop superseded frames.
  Show delay and disable input on missing acknowledgement or stale display
  after one second. Require a fresh frame and explicit resume if still leased.
  On unknown action outcome show uncertainty and stop. Never queue offline.

## Retention and audit

Synauta must **never store or log typed input and never record frames**, even
encrypted, sampled or on error. Keep only transient processing memory. Bound
each endpoint to one displayed and one pending frame (256 KiB encoded each,
check dimensions before decoding), 32 pending input events of at most 4 KiB
each for at most one second, and each relay direction to 512 KiB for at most
one second. Reject excess input visibly. Close on transport overflow. Clear
composition, canvases and queues on suspension or exit. Disable disk spooling,
cache, form restoration, session replay, debug traces, request body logging,
screen capture integrations and crash dumps along the path. Use no-store
responses. Keep payloads out of exceptions, URLs, analytics, room events,
attachments, prompts, persistence, backups and retry jobs. Fail closed where
operators cannot enforce this. Memory release cannot guarantee physical erasure
from managed heaps, GPU memory or OS swap. Require ephemeral browser storage
and disable password saving, form history and session restore for the controlled
context. Site-side collection and user-controlled screen recording lie outside
this guarantee.

Use a dedicated audit allowlist for open, denial, acquisition, revocation,
expiry, disconnect and handback. Keep only timestamp, internal owner, room and
instance IDs, random non-authorizing correlation ID, transition and fixed
outcome code. Restrict reads to that owner and authorized security operators.
Expire after seven days including replicas, exclude from backups. No headers,
tokens, URLs, free text, per-key events, frame hashes or packet traces. If
audit is unavailable deny new opens and stop active leases without delaying
revocation. An abrupt crash may leave an unmatched open.

## Review gate and evidence

The room must record a security verdict from a different model family against
the exact revision, with criterion results, severity, location and disposition
of findings. Require independent approval, owner acceptance under the room's
approval rules and **zero unresolved high or critical findings before
implementation**. Re-review changed designs. The verdict and acceptance record
are authoritative. This draft cannot approve itself.

Review the transitions above against these cases now. Require runtime evidence
from the later transport, controls and device verification items before enabling
use. Use synthetic data only.

| Case | Required observation |
| --- | --- |
| Boundary abuse | Malicious room markup cannot open a stream. A fake page cannot replace the trusted origin label. Treat the connector as agent-controlled. Attempt enrollment and pin replacement with a stolen connection credential. Both must fail. Agent access to broker keys, memory, enrollment material or the browser prevents acquisition. Document the remaining endpoint and site risks. |
| Relay | Inspect the connector and test relay. With a stolen connector credential, offer a substitute session key, fake fence acknowledgement and forged origin and frames. No attacker key enters the grant, no forged display appears and no owner input reaches the impostor. Only the declared metadata and encrypted stream appear. Substitute a peer, tamper, replay, downgrade and swap rooms. Each fails closed. Record the separate trusted service exception. |
| Control | Exercise missing, invalid and disabled settings, wrong owner, expired grant, competing devices and concurrent agent work. Only one authorized owner gets frames after exclusion. Stop, revoke, partition and restart during input. No stale action, automatic resumption or premature agent access. Verify explicit clean handback. |
| Leakage | Type a unique canary and display a distinctive image. Exercise success, rejection, retry, crash and slow consumers. Inspect viewer storage, proxy and application logs, traces, crash output, databases, queues, backups, room export, adapter output and agent history. Check decoded images and recording sinks as well as text. Require zero content, bounded buffers, expected audit events and expiry. |
| Devices | Run the echo scenario on desktop and phone with keyboard, touch, composition, zoom, rotation, assistive controls and backgrounding. Measure latency and bandwidth under both network profiles. Verify visible suspension, accessible Stop and no duplicate input after loss. |
| Release decision | Match the review to the revision. Missing approval or an unresolved high finding must keep implementation blocked. Report remaining limitations with the verdict. |
