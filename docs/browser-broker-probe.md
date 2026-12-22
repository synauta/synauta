# Isolated browser broker experiment

[ADR-0021](adr/0021-live-browser-operation.md) remains gated. **No OS is
approved for live use.** This standalone probe exercises a local fence with
one synthetic page. It has no connector entry point, enrollment, credential
reader, viewer, input or capture API. Normal browser tools stay on local
handoff. A passing unit suite does not establish OS isolation.

## Operator prerequisites

Linux is the sole candidate for the experiment. macOS and Windows are denied
before opening any descriptor. No equivalent isolation check exists here for
a shared desktop, remote debugging port, browser extension or ordinary MCP
installation. Do not use an everyday browser or a signed-in profile.

The operator supplies an **already running** headless Chromium and a trusted
supervisor in a dedicated, disposable Linux VM. One guest, one browser,
one ephemeral profile and one run. The agent and connector must be outside
the guest without host administration or access to its management console.
The supervisor and VM are external prerequisites. Synauta cannot infer these
properties from browser settings or prove them from inside an untrusted guest.

Before authorizing the probe and each second thereafter, the protected
supervisor must establish all of the following. Refuse to issue evidence on
any unknown. On loss withdraw evidence and signal Stop immediately.

| Evidence | Required check |
| --- | --- |
| dedicatedGuest | Verify guest identity, separate unprivileged broker and browser accounts, no agent or connector account, shell, remote login, shared mount, device or guest management path. Disable networking for this test. |
| privateRuntime | Verify the broker executable, process identity, immutable service definition and clean environment. Deny process inspection, signals, debugging, inherited handles and access to memory or runtime files from outside the trusted boundary. Disable dumps, traces and swap. |
| protectedSoftware | Verify a read-only operator-installed image including Node, dependencies, broker, browser, adapter, policy and trust store. No workspace code, user overrides or writable search paths. |
| protectedEnrollment | Keep keys, enrollment, control console and approval material unreachable from both untrusted principals. Use inert fixtures only. Never supply real secrets. |
| privateProfile | Verify a dedicated empty RAM-backed profile and private state directory, no sharing or snapshots. No browser or agent history, storage, workers, proxies, scripts, extensions, recorders, saved passwords, form recovery or restore. |
| noOtherAutomation | Check the browser command line, actual listeners and pipe holders. Require only the operator-supplied Chromium debugging pipe, no alternate transport, extensions or extra holders. Reject a disabled browser sandbox. |
| noDisplayAccess | Require headless operation without shared display, accessibility bridge, desktop control, screenshots or clipboard paths. |
| ephemeralCleanStart | Verify fresh guest provenance and fresh profile at provisioning. Keep that identity fixed until disposal. Never reuse a crashed or previously assigned guest. |

Run negative checks from **both** untrusted identities against synthetic
fixtures. Verify that reading, replacing or changing protected files fails,
that the browser cannot be controlled or observed directly and that neither
identity can issue evidence or approve discard. A root assertion alone does
not demonstrate these checks. Record only pass/fail and component versions.

## Protected Linux probe contract

1. Build with the repository's frozen dependencies and `pnpm typecheck`.
   The operator installs reviewed artifacts on the trusted image. Provision
   `/run/synauta-broker` under root-owned directories with no group or other
   writes, no ACL grants, links or mount substitution. Create `state` inside,
   owned by the broker, mode 0700. The probe atomically creates `state/claimed`.
   A second process, even for another connection, fails. Never clear this
   marker to recover. Quarantine the guest for operator disposal.
2. The protected operator provides the connection's authoritative `acp.json`
   in that directory, broker-owned mode 0400. Use compact JSON as emitted by
   JSON.stringify to exclude ambiguous duplicate keys in this experiment.
   Neither the referenced connection file nor any credentials are needed.
   Other copies in agent workspaces cannot authorize this probe.

   ```json
   {"connectionFile":"connection.json","agents":[{"instanceId":"10000000-0000-4000-8000-000000000001","command":"agent","cwd":"/workspace","liveBrowser":true}]}
   ```

3. Have the supervisor supply inherited anonymous pipes. Broker fd 3 reads
   Chromium fd 4, broker fd 4 writes Chromium fd 3. Close every extra copy.
   Require zero preexisting page or worker targets and no additional browser
   contexts. The [Target protocol](https://chromedevtools.github.io/devtools-protocol/tot/Target/)
   creates only a disposable context with a fixed synthetic data page.
4. Before executing the broker in its assigned process, the supervisor must
   atomically install `isolation.json` as root, mode 0444. Use exactly the
   eight boolean fields above set to true after verification, plus `boot`
   (Linux boot UUID), `pid` and `uid` (broker), `readPipe` and `writePipe`
   (exact procfs link targets for broker descriptors 3 and 4), `connection`
   and `instance` (assigned UUIDs), and `expires` (integer milliseconds since
   boot including suspend, at most 3000 ms ahead). Refresh by atomic
   replacement after rechecking. Never allow the connector to supply a file,
   path, descriptor or decision. The probe checks the record and policy
   before commands, on responses and every 100 ms. It trusts the supervisor
   for facts it cannot observe, including sole access and clean provenance.
5. Execute `node packages/acp/dist/broker/probe.js` under the dedicated
   broker UID with those descriptors and a protected console. Expect a title
   read and activation, exclusive acquisition, renewal, denied stale read and
   Stop. Only after the operator chooses disposal, install a root-owned
   mode 0444 `discard.json` containing just `{"discard":"<request UUID>"}`
   matching the protected console within 60 seconds. This decision is only
   for the synthetic context. The broker checks destruction and opens a
   fresh fixture before testing a new handle. Expect exit 0 and
   `Synthetic exclusion and discard passed`. A timeout, stale decision,
   unknown target or pipe failure must prevent successful handback.
6. Repeat with fresh guests. Interrupt during acquisition, remove permission
   during use, signal SIGINT or SIGTERM for local Stop, and interrupt disposal.
   Require denial and no automatic recovery. Restart in a claimed guest and
   verify denial. Keep uncertain state quarantined. Never transfer cookies
   or make a successful probe authorize a live session.

## Evidence still required

The local unit tests use mocked file metadata, streams and browser replies.
They cover policy denial, races, drain, stale capabilities, restart, discard
and protocol errors. No protected supervisor or real isolated browser was
provided for this run. The physical isolation checks, actual Chromium exchange
and interruption tests above remain unverified. The probe cannot authorize
owner handback or preserve site state. Authenticated owner control belongs to
the later authority item and live use remains disabled.
