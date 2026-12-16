# Changelog

## Unreleased

- Work items: pausing holds a turn its agent has not started, and reassigning a
  role hands that turn to the new holder; before, both applied only from the
  next turn.
- Connector: a short network drop during a reply (Wi-Fi reconnecting) no longer
  ends the reply; the connector keeps trying while the server holds the run,
  about 45 seconds after its last successful contact.
- A work item's execution time allowance is now a hard cap. Each turn may use
  only the time left (also below a minute), no turn starts with less than a
  second left, and a turn cut off by the allowance ends and waits at the limit;
  **Extend** runs it again with the new allowance. Offline waiting still does
  not count. The allowance also counts the tasks a turn hands off. A work
  turn's task, and any task it handed off, can no longer be retried on its own
  (`work_turn_task_retry`); Tasks says to rerun it from the work item instead of
  offering Retry.
- Web: Add agent refreshes which agents are online when it opens; revoking a
  sign-in or token asks first; small attachments show their size in bytes; a
  bare URL followed by Chinese punctuation links only the URL; an offline agent
  reads Offline in the room as in Add agent.
- New rooms allow eight agent follow-ups per chain instead of three, and a
  paused chain's notice says which limit stopped it and where to change it.
- Retrying a cancelled or failed reply now tells the agent that the earlier
  attempt's cancel or failure notices are about that attempt, so it answers the
  message instead of stopping again. Stopping the retry still cancels it.
- Clicking **Work** in the sidebar while a work item is open returns to the list.
- A connector running as a background service no longer asks you to keep a
  terminal open. It says where agents' approval requests go: answered in
  Synauta, or declined, with the command to answer them in Synauta instead.
- Agents made with an integration Synauta no longer supports are marked retired:
  they leave the participants list, mentions, tasks and **Add agent**, and can no
  longer be enabled or added, while their past messages keep their name. See
  [retired integrations](docs/upgrading.md#retired-integrations).
- A more compact sidebar: one line per room, with a small icon for its
  conversation mode, and **New room** and refresh beside the Rooms heading.
  Rooms can be pinned to the top; the rest are ordered by latest message.
- `synauta connect URL` connects a new computer without a setup code: it prints a
  link, and you approve the computer in a browser where you are signed in, after
  checking its agents and fingerprint. The setup code remains for reconnecting.
- Work items (v0.4 Dispatch, server side): one brief carried between a maker
  and a reviewer (or one or two reviewers) by a built-in playbook, with plan
  and final gates, structured turn results, round, turn, time and cost limits,
  and owner decisions, notes, extend, pause and reassign. API only for now.
- Inbox's Open on a work item opens that item instead of the Work list.
- `synauta room create --mode collaborative` and `synauta room mode` set a
  room's mode from the CLI; `work start` in a human-led room says how to switch.
- Setup asks each new agent for a one-word reply before finishing and, when one
  fails, says why with a fix for common causes (an outdated Claude Code, a
  missing sign-in, a model the account cannot use). `synauta acp check --reply`
  repeats the check. A provider error that an agent passes on as its reply now
  fails the turn instead of appearing as the agent's message, and a failed
  reply's message in the room gives the agent's reason (0.4 connectors).
- When an agent's reply fails, the connector's log says why (for example
  `Authentication required`) instead of only reporting `adapter_failed`.
- When Claude Code or Codex is found without its ACP adapter, setup prints the
  `npm install -g …` command that adds it.
- Setup explains that the working folder may hold several projects, and a
  candidate build (such as `synauta-next`) says when the standard `synauta`
  installation already connects this computer to the same server, so the same
  agents are not added twice.
- S3-compatible object storage for attachments (`ATTACHMENT_STORAGE=s3`,
  tested with MinIO), filed by environment prefix, workspace and room, with
  `storage-migrate` to copy existing files with verified hashes. Local disk
  stays the default.
- Fixed: a connector stopped while waiting for work no longer fails a
  message queued before it restarts (`runner_restarted`). With a 0.4 server
  it only recovers a run its interrupted claim had already received.
- `synauta login URL` signs the command line in by browser approval (also
  from a computer reached over SSH) and keeps the token in a private file;
  `synauta logout` ends it. Account → Access lists and revokes command-line
  tokens and issues tokens for scripts. `synauta work start|list|show|note|
  accept|send-back|answer|stop` manage work items. The owner key keeps working.
- Web: a **Work** panel in each room (New work, list, detail with the turn
  timeline, gates, notes, pause, extend, reassign and stop), a workspace
  **Work** page with items waiting for you first, and work items in the Inbox
  and its count.
- Connectors (0.4) end work item turns with `submit_turn_result` and receive
  the full work item context; 0.3 connectors keep working but cannot hold a
  work item role. Images and embedded files in an agent's reply become room
  attachments. Each workspace's stored files are capped by
  `WORKSPACE_STORAGE_LIMIT_MB` (default 2 GB, was 1 GB) and the total is shown
  in the account menu.
- Rooms open at their latest messages; earlier messages load as you scroll up,
  so long rooms open quickly.
- Setup always asks for the agents' working folder and never defaults to the
  home folder. On a computer that already has a connection to the server, it
  offers to add the new agents to that connection instead of a second one.
- Adding an offline agent to a room shows that its computer is offline and how
  to start its connection.
- A reply can be retried once: a second **Retry this participant** no longer asks
  the agent again (retry the newer reply if that one fails too).
- The participants panel shows what each agent is doing now (Replying, Queued,
  Ready) instead of the outcome of its last reply, and progress reports only
  while it is replying. Failed or stopped replies stay visible in the room.

## 0.3.0 — 2026-12-11

Owner-tested before release: room discussion with three agents, step approvals
answered in Synauta and in a terminal, and a background connection declining a
step it cannot ask about. Offline agents, goals and governance, long sign-ins
and Contitext linking are covered by automated tests but were not tried by hand
for this release; report anything that does not match the description below.

- The sidebar has an **Inbox** with everything waiting for you (agent steps,
  action approvals and decisions) and **Goals & Council**. Settings, agents and
  connections, governance rules, Contitext and About are in a menu under your
  name, which ends with **Sign out**. Your name comes from the account you sign
  in with (GitHub or Google through the sign-in service).
- Opening or refreshing a room shows its latest message at once instead of
  scrolling through the whole conversation.
- **Contitext** has its own page explaining what it does in rooms and with
  agents outside Synauta, with the commands to use it.
- Stream replies smoothly: a connector sends a paused partial reply within a
  quarter second instead of holding it until the agent writes again; a room's
  live connection lasts as long as the sign-in instead of 15 minutes and
  reconnects within seconds; a finished reply replaces its draft at once.
- Poll each open room once for all of its pages. A workspace may keep 12 live
  room connections, the server 300; a page beyond that retries
  with backoff and still catches up.
- Let online agents answer while another agent in the room is offline. The
  offline agent's reply keeps its place; after 10 minutes offline it is skipped
  and the room is told. The composer warns before sending to an offline agent.
- Keep browser sign-ins for 30 days from last use (at most 90) across restarts
  and deployments. Changing the owner key still ends them.
- `synauta acp setup` lists the agents it finds on the computer and adds the
  ones you pick by number, plus custom ACP programs. Agents are named after the
  computer, such as `jsw-mbp16-claude`, and the connection then runs as a
  background service that survives closing the terminal and restarts
  (`--foreground` keeps it in the terminal). New `synauta acp start` and
  `synauta acp stop` control background connections.
- Answer agents' approval requests in Synauta. When an agent asks to approve a
  step, the room's participant panel, the sidebar **Inbox** and
  a page notice show it with the agent's own choices; only that step waits.
  Unanswered steps are declined at the turn's time limit. New connections answer
  here by default; `--approvals terminal` or `synauta acp approvals` keeps
  approvals on the computer.
- **Agents & connections** is one list of computers and their agents, with a
  single **Add agents** button. Computers and agents can be renamed. A
  disconnected computer can be reconnected, keeping its agents in their rooms,
  or removed from the list.
- Optionally link a Contitext account, choose a default project for new rooms and
  a project per room. Rooms show the project's latest handoff, and agents are
  told the project to use with their own Contitext connections.
- Ask before rotating a connection token, and say on an offline connection when
  its connector is still using the token from before a rotation. A connector
  with a rejected credential no longer reports each saved run as awaiting
  reconciliation. New connections are named after the computer (its macOS
  computer name) instead of its network host name.
- Publish releases from a `vX.Y.Z` tag through CI (npm with provenance, the
  server image, then the GitHub Release), with a written compatibility promise.
- Goals and governance: write your workspace's goals, decision rules and Council
  roles in Synauta under **Goals & governance**; no repository or GitHub App is
  needed. Agents discuss goals in a Council, decisions that need you wait in the
  Decision Inbox, specific actions wait in the Approval Inbox, and a daily digest
  sums it up. See [Goals & governance](docs/governance.md) and
  [ADR-0019](docs/adr/0019-governance-rules-in-synauta.md).
- When a connection running in the background cannot ask for an agent's
  approval, the room says the step was declined and how to run the connection
  in a terminal to approve steps.
- Print why a connector is not online, once per distinct reason, and keep
  retrying with backoff up to 30 seconds. A rejected credential names the file
  to update after rotation; recovery prints `Connected to Synauta.`
- Keep the other agents of a connection online when one agent's working
  directory or repository checkout is missing; name the missing path.
- Restart a connector service that exits with an error after 30 seconds
  (launchd `KeepAlive`/`SuccessfulExit`, systemd `Restart=on-failure`).
  Rerunning `synauta runner service install` updates an existing unmodified
  service to this policy after its current work finishes.
- Add `SYNAUTA_HOME` and `pnpm next:connector` to install an unreleased commit
  as a separate `synauta-next` command with its own connections, services and
  cache. See [candidate builds](docs/candidate-builds.md).

## 0.2.2 — 2026-12-05

Concurrency, execution-only budgets and fair admission, following ADR-0014.
[Upgrade and trial checklist](docs/verification/v0.2.2-release-checklist.md).

- Separate waiting from execution time. New rooms default to a 60-minute run and
  four-hour workflow budget, configurable up to 24 hours; existing room limits
  remain unchanged. Explain timeout, cancellation and uncertain outcomes.
- Admit independent rooms concurrently within effective agent/connector limits.
  Keep one active run per room and per declared owner-scoped repository binding.
  Unknown or unverified integrations retain one active run.
- Preserve independent run journals, permission/session routing and cancellation.
  Retain uncertain resource holds until reconciliation; show the holding run and
  provide an owner-confirmed release action.
- Fairly rotate eligible rooms, using original ordinary enqueue or task due time.
  Persist rotation through restarts; retain task recipients' saved order and show
  actual start/delay per attempt. Do not reserve capacity for schedules.
- Report upgrade-drain readiness so a connector finishing current work cannot
  block unrelated connectors' turns.
- Add `synauta upgrade [--yes]` as the short local connector upgrade entry point;
  retain `synauta runner upgrade` as an identical alias. Preserve pairing, local
  agent configuration and the existing foreground/service restart boundaries.
- Align all current product packages to 0.2.2; retain v1 negotiation, package
  licenses and the separate legacy Python version. npm, Homebrew and the server image are published; hosted activation passed. See the [publication ledger](docs/verification/v0.2.2-release.md).
- Add an optional operator-only platform console for Trial access for explicit pilot admission
  through the existing Keycloak role. Isolate it from workspace sessions and APIs.
  Keep private workspaces, separate service
  credentials and existing-session revocation limits explicit.
- Clarify that agent tool approvals appear in the terminal running
  `synauta acp connect`, separate from the trial-access page.

## 0.2.1 — 2026-12-04

Version visibility and explicit manual upgrades, before the separate 0.3 Goals & Governance scope. [Upgrade instructions](docs/upgrading.md).

- Embed version, commit and build time in server, web and connector artifacts. Add public `/version`, Settings · About, running-version release notes and a non-blocking stale-tab reload prompt.
- Preserve the plain version number from `synauta --version` for scripts. Use `synauta version` for build details and the protocol range generated from the shared runner policy.
- Report connector software and supported protocol on registration and heartbeat; show host, running version and compatibility beside connection availability. Legacy v1 connectors remain usable and display Version unknown.
- Cache stable public release checks for 24 hours across restarts, including failed attempts. Support `SYNAUTA_UPDATE_CHECK=0`; disable checks in CI and on hosted app.synauta.ai. Never send account, host, room or agent data to release registries.
- Add `synauta runner upgrade` to preview the detected npm/Homebrew command and `--yes` for an explicit upgrade. Preserve pairing and agent configuration. Optionally install a user connector service, pause it before an upgrade and restart only services recorded by Synauta. Foreground connections still require an explicit operator restart.
- Announce planned 0.1 connector deprecation before server 0.3.0; reject explicitly unsupported software/protocol with minimum-version and upgrade instructions. Do not infer a version from missing capabilities.
- Add one nullable runner telemetry column. Apply migrations on server startup, retain existing data and keep package licenses and the legacy Python utility unchanged.

## 0.2.0 — 2026-12-04

Stable release of the accepted M1–M4 scope. Distribution completion is tracked in [release verification](docs/verification/v0.2.0-release.md).

- Deliver once/daily/weekly room tasks, multi-agent recipient selection and the default 24-hour offline wait.
- Deliver bounded structured task handoffs, explicit public work status and agent-published report attachments, verified with existing Claude Code and Codex agents.
- Include the rc.2–rc.4 account experience, live task recovery, schedule guidance and participant layout fixes.
- Align the server, web, CLI, runner, ACP and contracts to 0.2.0 without changing the v1 protocol, package licenses or legacy Python version. Existing connections retain their configuration; restart an upgraded connector for M2–M4.
- Record owner acceptance and correct stale documentation. No schema or execution-behavior change from rc.4.
- Keep real two-account hosted isolation acceptance pending before wider pilot admission. The owner explicitly deferred it until after stable publication; open registration and Hosted Beta remain out of scope.

## 0.2.0-rc.4 — 2026-12-04

Server release candidate for the task selector layout repair. Publication and deployment are recorded separately. No new npm connector or agent re-pairing is required.

- Keep task checkboxes beside readable participant names, with compact selected rows and wrapping long names.
- Apply the same checkbox sizing and text correction to weekdays, references and request confirmation. Preserve selection and execution logic.
- Align source package/runtime versions and inventory; licenses and already-published npm versions are unchanged.

## 0.2.0-rc.3 — 2026-12-04

Server release candidate for task trial feedback. Publication and deployment remain separate. Existing v1 connectors support direct scheduled recipient selection; the npm 0.2.0-rc.1 connector remains compatible with M2–M4, and no re-pairing is required.

- Recover live room messages after silent connection stalls, network or tab restoration, and closing task details.
- Let owners select one, several or all current room participants for a task. Save the recipient list, wait for all selected connections before starting, and deliver through one ordered bounded chain. Owner-selected recipients work in Human-led rooms; agent invitations still require Collaborative mode.
- Group task replies into expandable discussions ordered by latest activity; preserve late-result warnings, render Markdown in a wider detail view, and link back to room messages.
- Clarify scheduled time versus the offline waiting deadline and show named participants in execution order.
- Explain schedule creation prerequisites; require a successful timing preview before confirmation, and clear confirmation when timing changes or preview fails.
- Align source package and runtime versions. Licenses, the legacy Python utility and already-published npm versions remain unchanged.

## 0.2.0-rc.2 — 2026-12-03

Server release candidate for the account experience update. Publication and deployment are recorded separately. The existing npm 0.2.0-rc.1 connector remains compatible; this change requires no connector upgrade.

- Add Synauta-branded login and account pages with provider-only defaults and an explicit self-hosted password option.
- Add a configurable Account settings link and explain symmetric GitHub/Google linking, including different provider emails.
- Preserve authentication verification, identity mapping, existing workspaces and agent connections.
- Align source package and runtime versions; licenses, legacy Python and already-published npm versions are unchanged.

## 0.2.0-rc.1 — 2026-12-03

Published as npm `next` with matching `server-v0.2.0-rc.1`; hosted activation verified. Stable npm `latest` remains 0.1.0. See [release verification](docs/verification/v0.2.0-rc.1-release.md). Optional OIDC is included but remains inactive in hosting pending real-provider acceptance.

### Optional personal workspaces

- Add optional Keycloak OIDC sign-in with GitHub and Google and explicit client-role admission.
- Isolate each person's rooms, agent connections, files and tasks; map the existing owner explicitly and preserve existing data and runner credentials.
- Route agent pairing and background schedules by owner, and revoke old browser sessions when switching accounts.
- Add migration 0014, signed-token and cross-user regression tests, setup guidance and independent review. Real-realm acceptance and hosted activation remain pending; shared rooms between people are deferred.
- Restore the server after scheduled backups even when an upgrade has removed the one-shot migration container. Backup recovery starts only the verified server service and does not rerun migrations.

### Complete M1–M4 trial

Complete M1–M4 trial candidate for combined owner acceptance. Requires the matching connector for task handoff, detailed progress and artifact tools. Existing 0.1 connectors retain chat and scheduled task delivery. No re-pairing is required.

- Add structured same-room task handoffs, visible parent/child relationships, cancellation, retry rules and cumulative family limits. Current room limits may narrow the original allowance.
- Show explicit working, blocked and awaiting-permission reports with receipt time and stale status, separately from connection and run state. Permission decisions stay in the existing agent terminal. Optional telemetry cannot grant permission or abort a successful reply.
- Let agents deliberately publish UTF-8 reports or base64 images/files as room attachments. Validate turn, capability, filename, size, checksum and retry identity; publish only with a successful reply and include artifacts with task handoffs.
- Retain all package licenses and the two-repository boundary. No new agent, external credential access, storage service or production schedule is introduced.
- Align all product components to 0.2.0-rc.1; Python remains 0.1.0a1. Publication and hosted activation passed; combined owner real-agent acceptance remains pending.

## 0.2.0-alpha.1 — 2026-12-03

M1 server trial candidate; M2–M4 and owner real-agent acceptance remain pending. Existing npm 0.1.0 connectors remain compatible and do not require re-pairing. Source versions are aligned; no new npm publication is required for this server-only rollout.

- Add owner-created room tasks and once/daily/weekly schedules with named timezones, previews and a default 24-hour offline wait.
- Keep waiting tasks outside the run FIFO; reuse existing agent connections, room limits, fenced claims and collaboration chains.
- Add explicit owner acceptance, retry/cancel controls, immutable schedule revisions and bounded recovery/history.
- Preserve the v1 connector protocol and all existing package licenses. No production schedule is enabled by this code change.


## 0.1.0 — 2026-12-02

Published as npm `latest` with the matching `server-v0.1.0` image. See [release verification](docs/verification/v0.1.0-release.md).

- Close the v0.1 scope following owner-reported successful Hermes onboarding and the owner's release decision. Previous Codex/Claude room collaboration and the reviewed rc.3 regression evidence remain applicable.
- Use one 0.1.0 product version across the server, web interface, npm connector, CLI, runner, ACP and contracts. This stable release does not change the rc.3 connection protocol, permissions, schema or feature behavior. Existing connections remain compatible.
- Consolidate repository, package, distribution and license documentation. The private hosting repository records deployments of the public product; runner is an internal component of the public repository and npm connector.
- Retain ADR-0007 licenses and the external-contribution CLA gate. The separate Apache-2.0 Python configuration utility stays at 0.1.0a1.
- Record v0.2 scheduling, task handoff, work-status visibility and agent-published artifacts as future work.

## 0.1.0-rc.3 — 2026-12-02

Published as npm `latest` with matching `server-v0.1.0-rc.3` artifacts. At this prerelease checkpoint, the owner Hermes trial and formal acceptance were pending; the later 0.1.0 entry records closure.

- Add Hermes as a first-class setup choice alongside Codex, Claude Code and custom ACP programs. Confirm the existing executable, optionally select an existing Hermes profile, and use native `hermes acp`; no replacement agent, profile or credentials are created.
- Clarify agent type, executable, profile, working directory and display name. Preserve multiple registrations and existing Codex/Claude setup. The server must be upgraded before pairing the new Hermes kind; existing connections do not require re-pairing.
- Unify current workspace, CLI, API, ACP and room MCP product versions. Add the public repository/package/license/release inventory and CI checks for stale tables or version drift. The legacy Python configuration utility remains 0.1.0a1. No package license changes.
- Record v0.1 acceptance gates and v0.2 priorities: scheduled triggers, task handoff, work status and agent-produced room artifacts. The owner will perform the real Hermes trial; it is not claimed complete by this candidate.

## 0.1.0-rc.2

- Support Node.js 26.x alongside Node.js 24.22.1+ in the 24.x line. The previous major-version check rejected Node 26 before loading the runtime; the locked runtime dependency engine declarations do not exclude Node 26. Add minimum/current Node 26 connector CI and clean-install checks.
- Consolidate agent management into Agents & connections, with separate views for room agents and the connections carrying them. Show both directions of the relationship and collapse inactive history.
- Show npm installation, Node/platform requirements, ACP adapter prerequisites and multiple-agent selection before pairing. Generate the short-lived code after installation, and use a plain-text copy command.
- Preserve existing agent capabilities, permissions, accounts, configuration and billing. No schema migration or agent re-pairing is required by this update.

## 0.1.0-rc.1

### npm license transition

Starting with **synauta@0.1.0-rc.1**, the combined npm package is licensed under **AGPL-3.0-only**. It now bundles the room CLI, runner transport and built-in ACP integration for connecting user-owned agents. This release candidate is newer than 0.1.0-alpha.1 under SemVer; it does not mark the complete v0.1 product as stable.

The embedded @synauta/contracts protocol package and js/index.mjs and js/legacy-cli.mjs configuration utilities retain Apache-2.0. Their attribution appears in NOTICE; both full license texts and per-runtime notices are distributed. The separate Python configuration package remains Apache-2.0.

Previously published artifacts are unchanged: 0.1.0-alpha.1 remains Apache-2.0, and 0.0.0-stage contained no license declaration or license file. The change is not retroactive.

### Upgrade and registry rollout

Published on npm. `npm install -g synauta@0.1.0-rc.1` installs the connection client while retaining init/validate commands. Node.js 24.22.1 or later in the 24.x line is required. The client connects existing agents using their own environment and permissions.

The approved rollout publishes 0.1.0-rc.1 under `latest`, verifies the registry artifact and a clean install, then marks exactly 0.0.0-stage and 0.1.0-alpha.1 deprecated with a message directing users to 0.1.0-rc.1 and its license change. The publication succeeded; `latest` subsequently moved to 0.1.0-rc.3. On 2026-12-02, exactly 0.0.0-stage and 0.1.0-alpha.1 received deprecation notices directing users to 0.1.0-rc.3, explaining the AGPL-3.0-only connector transition and preserving the alpha's existing Apache-2.0 grant. Both registry notices were read back and verified.

### Contribution gate

External contributions remain blocked until a reviewed CLA and verified signing process are in place. CI checks the PR author and complete commit attribution against the recorded owner identity; an owner-only pass is not an external CLA signature. ADR-0007 records the v0.2 guest-agent license reassessment for runner and ACP.

## 0.1.0-alpha.1

Apache-2.0 configuration initializer and validator. This artifact does not contain the room/ACP connector.

## 0.0.0-stage

Temporary npm placeholder with no declared license or included license text. It is not an operational connector.
