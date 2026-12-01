# Hosted runner acceptance

Verified on 2026-11-30 against `server-v0.0.4-rc.1`, public source `ce67f31434dbb6af50b833d2e95021bc234d3b5f`. An independently installed candidate package ran on macOS and connected outbound over HTTPS to the server on a separate machine. This used real Claude Agent SDK, server-side GPT and Codex SDK participants, with a committed snapshot of the public Synauta repository. No private repository or existing owner conversation was used as a prompt.

## Observed scenarios

- A plain note containing quoted routing tokens created no runs.
- Ordered `@all` produced Claude, GPT and Codex responses in that order. All recovered the prior note's marker. GPT explicitly saw Claude's response; Codex explicitly saw both preceding replies. The native agents read the committed documentation and published reports.
- A single Claude mention produced a structured invitation to Codex. Codex assessed the preceding explanation rather than answering an independent prompt.
- A bounded exchange stopped at three follow-ups and four invocations, with chain reason `followup_limit`.
- Stop reached one active native run and one queued successor. Both ended cancelled, with only one invocation recorded for that chain.
- The dedicated runner credential was rotated during operation and replaced atomically. The process remained online and continued working after the old credential's grace interval.
- Streaming observation received nonempty SSE drafts from a real remote native response. This is application streaming evidence, not a physical phone push-delivery test.
- A controlled 55-second suspension made the native lease expire. The server displayed an interrupted result and required explicit retry. Resuming the runner did not create another invocation or dispatch a successor.
- After interruption, a controlled hosted application restart preserved audited durable table columns, attachment bytes and credential files. The changing runner-heartbeat timestamp was excluded from the comparison. The interrupted task remained interrupted; it was not replayed.
- GPT described the colors of a synthetic image. Codex explicitly reported that only metadata was available and refused to infer image contents from GPT's answer. Native image-input capability was not claimed.

The completed scenarios contain fifteen run records: twelve succeeded, two cancelled by Stop and one interrupted after lease expiry. One cancelled record was never dispatched. Unknown native/provider costs remain explicitly unmetered; these counts are not an assertion of exact provider charges.

## Repository and output boundaries

The installed package read the public repository snapshot through its actual MCP subprocess. Its catalog contained only `list_files`, `read_file`, `request_reply` and `publish_file`. Four outside-snapshot/secret-path reads and five undeclared write, shell, commit, push and unrelated-MCP tools were refused. The actual macOS startup probe confirmed kernel write denial. A report was written only to isolated output storage; the source commit, working tree and checked file hashes remained unchanged.

Three reports from real native calls downloaded successfully with matching SHA-256 checksums and the expected marker. Two exports of settled native history were identical and excluded the owner credential. These checks supplement the existing protocol, fencing, late-result and limit regressions; they do not replace them.

## Persistence and limits

The installed runner is available through a reviewed user-scoped background job. The temporary foreground process exited before that job started, so one process owns the state directory. The runner still depends on the user session, an awake host and provider connectivity. Sleep, network loss and a fully rebooted host are distinct from the controlled process-suspension test.

Physical-phone PWA/push/Stop, mobile-data/background behavior, passkey enrollment, a genuine nightly backup invocation and independent recovery, whole-host reboot, and licensing/CLA completion remain tracked in the [v0.1 acceptance ledger](v0.1.md). Host names, paths, credentials, run identifiers, raw transcripts and operational evidence remain private.

GPT-6.1 Sol independently reviewed the evidence summary, remaining acceptance claims, updated push documentation and licensing implementation inventory. No remaining blocker was reported. Public-boundary, English documentation, local-link and diff checks passed; no product source was changed by this evidence update.
