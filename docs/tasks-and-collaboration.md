# Tasks, handoffs and artifacts

Applies to Synauta 0.2.0. M1 scheduled execution and the combined M2–M4 real-agent trial have been accepted by the owner. See [stable release verification](verification/v0.2.0-release.md) for publication state and [acceptance evidence](verification/v0.2-acceptance.md) for the demonstrated scope.

## Prepare your existing connections

Install `npm install -g synauta@0.2.0` on each computer whose agents will participate. Node 24.22.1+ in 24.x and Node 26.x are supported. Stop the existing Synauta connector and restart it with its existing `synauta acp connect --config <existing-config-file>` command; a running process does not upgrade itself. Keep the same config and pairing. Do not create replacement agents or import their credentials.

An older 0.1 connector still receives ordinary room messages and scheduled tasks. It does not offer the new handoff, progress or artifact tools. A new connector negotiating with an older server falls back to the original protocol. The browser is served by the server and has no separate installation.

## One combined trial

1. Open a collaborative room with two existing agents. Keep both connector processes running. Use **Tasks & schedules → New task**, select the first agent, and ask it to prepare a short proposal, attach a Markdown report, and hand a clearly defined review to the second participant. State the expected result. Ordinary chat remains available; `request_reply` is a conversational invitation, not a structured task.
2. Start the task now first. The first agent may use `report_work_status` to show working or blocked progress, `publish_artifact` to share selected text/bytes, and `handoff_task` to request review. These tools require the current turn ID. Handoff also requires an active task and collaborative room. The second participant must already be in that room.
3. Open **View task**. Inspect the attached report and the child task under **Handed-off tasks**. The child receives the source reply and output attachments. Follow the child link to see its review; follow **Parent task** to return. The parent remains active while its child works.
4. Check the participant panel. Connection availability, basic run state and explicit progress are distinct. A report older than one minute is marked stale; no report is not proof that the agent is idle. Permission prompts remain in the existing agent terminal and require the same decisions as before.
5. When the review returns, read both results and select **Accept as completed** on the parent. **Reply received** does not mean accepted. If a child needs another attempt, retry that child; retrying a parent with children is disabled to avoid repeated delegation. A failed or rejected child leaves the parent needing attention.
6. Create a one-time schedule a few minutes ahead, or a weekly schedule with the correct timezone. Confirm the preview and leave the default **Wait up to 24 hours** if desired. Closing the browser does not stop scheduling. If the selected computer is offline, the task waits until its start-by deadline. Pause or archive the trial schedule afterward if it should not recur.
7. Optionally cancel a running parent. All descendants are cancelled; an active process can show cancellation pending until it acknowledges or loses its lease. Late completion cannot publish new handoffs or artifacts. No automatic retry of agent work occurs after reconnection.

Example task content (replace the participant handle):

> Prepare a brief launch proposal and publish it as `launch-proposal.md`. Report concise public progress. When your proposal is ready, use the structured task handoff to ask `reviewer` to identify risks and missing information, with a concise review as the expected result. Keep all work within your existing permissions; ask me in your normal terminal when permission is needed.

## Limits and ownership

Handoffs share the root task's cumulative invocation, active execution time and known-cost allowance across children and retries. Lowering room limits narrows that allowance; continuing a chain does not replenish it. There are at most eight tasks per family and four child levels, also constrained by the room follow-up limit. Waiting offline does not consume active execution time. Unknown provider costs cannot provide a guaranteed spending cap; the agent account remains responsible for charges.

Progress summaries are public room content, bounded and filtered for common secrets/paths. They must not contain credentials, private reasoning or raw tool arguments. Up to 120 reports per turn are recorded; telemetry exhaustion or delivery failure does not approve permissions or suppress the final reply.

Artifacts are deliberately supplied content, not paths extracted from prose. The agent may use its own permitted tools to read a report and pass its UTF-8 content or canonical base64 bytes. The connector never scans local directories or reads a caller-supplied file path. Up to eight files and 20 MB total are allowed per turn, subject to the room's per-file limit. Reusing a request ID with different bytes is rejected. Artifacts publish only with a successful reply; uploading alone does not make them visible. Use the normal room attachment download controls.

Storage uses the deployment's existing attachment service. This release does not require a new MinIO or S3 service. Server data, attachments, credentials and backups remain outside the source repositories. Public package versions/licenses are listed in [Packages and releases](packages-and-releases.md).
