# Goals & governance development preview

This branch contains the first v0.3 implementation slices. It is not a release.
The currently published product version remains unchanged. Read the
[implementation plan](specs/v0.3-implementation-plan.md) and
[completed/pending matrix](verification/v0.3-development.md) before enabling it.

## Validate a definition locally

Copy [the synthetic example](../examples/governance/README.md) into a governance
repository and adapt the charter, goal, roles and policies. In a built checkout:

```sh
node js/cli.mjs governance validate examples/governance
```

A future published connector will expose `synauta governance validate DIRECTORY`.
This command works offline and needs no owner token or agent credentials. Success
means the files satisfy the schema; it is not an approval or runtime activation.

## Configure the source after review

Use a GitHub App with repository contents and pull requests **read** permissions.
Install it only on the governance repository. The branch must be the protected
default branch. Merge the initial definition through a PR as an approved human.
If governance shares a code repository, a later unrelated head commit must still
have valid human-merge evidence before that head can be activated.

The operator supplies `GOVERNANCE_APP_CONFIG_FILE`, an absolute private JSON path:

```json
{
  "appId": "123456",
  "privateKeyFile": "/absolute/private/github-app.pem",
  "grants": [
    {
      "ownerId": "11111111-1111-4111-8111-111111111111",
      "repository": "example/governance",
      "installationId": "12345678"
    }
  ]
}
```

Use the actual Synauta workspace owner ID, not a GitHub username. This UUID is
operator configuration, never selected from model output. Keep both files out of
Git; on Unix the private key must be a regular file without group/other access.
Without a configured grant, ordinary rooms work and source activation is disabled.

Optionally set `GOVERNANCE_WEBHOOK_SECRET_FILE` to a private file with a random
secret of at least 32 characters. The GitHub App's push webhook can target
`/hooks/github-governance` with that secret. It only requests an earlier verified
poll. Polling still works without a webhook. Publishing a new ingress endpoint is
an operator rollout decision, not a requirement for local development.

## Owner flow

1. Open **Goals & governance** from the workspace sidebar.
2. Configure the repository, branch, directory, charter workspace ID, installation
   and approved numeric GitHub user IDs. Save, then **Sync governance**.
3. Inspect the active commit and goals. Rejected or unreachable changes leave the
   previous active revision intact and show a reason.
4. Record a progress note on a goal. Choose **Start a Council**, an existing room,
   and at least two distinct existing agents assigned to proposer/reviewer roles.
5. Open the room to follow the ordinary task discussion. The connector must support
   the new `governance-decisions` capability; old connectors can still do ordinary
   room work. Offline waiting uses existing admission rules.
6. Review **Decision Inbox**. It shows classification inputs and traceability.
   Approve, Reject or Ask records planning judgment. It does not grant permission
   for deployment, spending, messages or an agent's terminal operation.

The initial prompt is abbreviated. During a Council, agents read the complete
immutable agenda with `synauta_room.read_council_agenda`, starting at page zero and
following `nextPage`. It includes all active goal definitions, charter, policies,
roles, selected participants and latest goal observations. The server validates
page bounds before queuing work. Reading a page requires the current turn's
scoped credential; old turns and ordinary rooms cannot read that snapshot.

The agenda includes the oldest 50 unresolved owner questions and the latest 50
decisions, with an explicit count of additional questions. Questions stay open
until you select **Resolve question** and supply a note. Agents answer with
`answersAsk` pointing to a question in that session's agenda. An answer is not
acceptance or a rewritten original decision. Resolving removes the question from
future agendas; already-queued snapshots remain immutable. The original Ask and
any exported record stay unchanged, and the resolution is recorded separately.

Agents can include `progress: {status, note}` in a `goal_progress` decision.
Policy L1 records an operational observation after a successful turn; policy L0
only records the proposal. Requesting L1 cannot turn an L0 rule into permission:
it requires owner review instead. L2 waits for the owner's approval and L3 has no
effect. A `done` observation always requires at least L2 owner approval. Every
applied observation links its source decision, and retries cannot apply it twice.
This does not change Git goals, completion criteria, credentials or permissions.
Owner-entered observations are labeled separately. Unknown categories/goals
require correction; unreported costs stay unknown. No recurring Council is enabled
automatically.

## Specific action approvals

**Approval Inbox** is separate from the planning Decision Inbox. A governed task
can request one L2 action with an operation name, exact JSON parameters, stated
cost, rationale and continuation instructions. The server classifies the decision;
L3 actions and malformed decisions are refused. The request defaults to a 24-hour
expiry, bounded to one minute through 24 hours. Expiry never grants permission.

The connector must negotiate `action-approvals`. The agent calls
`synauta_room.request_approval`, then ends its turn without executing the action or
leaving operations in flight. Only a successful, quiescent completion parks the
task. It releases its lease, capacity and repository hold; uncertain execution
keeps the existing hold and resolution procedure. An ordinary **Continue** cannot
bypass the Approval Inbox. Room repository rebinding and connector repository
remapping remain blocked while the task is parked.

Open the compact room link or **Goals & governance → Approval Inbox**. Review the
requester, category, cost (including unknown), dissent, expiry and exact parameters.
Confirm that review before **Approve this action once**, or reject with a reason.
Only the first valid owner decision takes effect. The page refreshes outcomes and
has an option to include decided requests. A link requires sign-in and never
approves by itself; a short-lived internal return destination survives sign-in.

The dispatcher returns approval, rejection or expiry in a fresh turn of the same
task family. Used execution/cost/invocation budgets survive, while parked time is
waiting. The continuation reacquires room, agent, connector and repository
admission. It is not an immediate execution guarantee. Cancellation or a changed
governance revision fences the continuation. Offline or older connectors show
their waiting/upgrade state instead of receiving incompatible work.

Immediately before an approved operation, the agent calls
`synauta_room.consume_approval` with the exact action JSON. The connector computes
its canonical SHA-256. The server checks owner, requester, continuation run, live
lease/fence, current governance, hash and expiry, and consumes it once. An uncertain
transport response grants no execution and is not retried. A consumed approval is
evidence of permission consumption, not evidence that an external action succeeded.

This is a cooperative workflow boundary. Synauta neither executes the action nor
semantically verifies every parameter of an arbitrary external tool. The existing
agent must enforce the declared bounds, honor the outcome and retain its own
harness permissions. Synauta does not replace that harness or intercept unrelated
tools. Notifications are a separate pending slice; this preview does not send
approval email or webhook messages.

## Proposal evidence and durable decision records

Council agents can include `proposal.baseCommit`, `proposal.affectedFiles` (relative
to the governance directory), and an optional PR repository/number/head commit.
They use their own existing Git permissions to open a PR. **Check PR reference**
uses the read-only App to verify the base/head commits, target branch, status and
exact changed-file set. File evidence comes from an immutable commit comparison,
not the mutable PR files endpoint. This is a dated observation, not ratification
or governance activation. A subsequent change requires a new check or proposal.

A reviewer records a separate decision with `reviewOf` pointing to the original
decision ID shown in the room. It must be a different registered agent with the
review role, in the same Council and goal. The decision detail lists these reviews;
the presence of a reviewer in the participant list alone is not review evidence.

**Download Markdown record** freezes a final planning decision, owner action and
current PR evidence once. It includes bounded peer-review excerpts, IDs and hashes;
the complete reviews stay accessible by their IDs. Later reviews do not rewrite
the exported snapshot. Repeated downloads return the same bytes and SHA-256.

Git projection is optional and separate from the source reader. The operator may
set `GOVERNANCE_WRITER_CONFIG_FILE` for a dedicated App with contents **write** on
an explicitly selected audit repository. The file has `appId`, `privateKeyFile`
and `grants`, as above, but each grant additionally specifies `branch` and
`directory` for the decision records. Use a branch whose rules permit this App to
create records; write rejection is shown rather than bypassing branch protection.
The UI shows the exact destination before the owner selects **Publish record**.
No configuration enables automatic publication. Repository readers can see the
export, so select a destination with suitable access.

Projection creates `<directory>/<decision-id>.md` without an update SHA. Existing
identical bytes reconcile a retry; different bytes produce a visible conflict and
are never overwritten. A changed configured destination requires operator review;
it is not silently substituted on retry. No reader token is reused for writing.
These mechanics follow GitHub's [commit comparison](https://docs.github.com/en/rest/commits/commits#compare-two-commits)
and [create-file API](https://docs.github.com/en/rest/repos/contents#create-or-update-file-contents).

## Remaining operator and live gates

Real GitHub App/writer configuration, existing-agent acceptance and useful
unattended trials remain pending. Synauta does not automatically generate or merge
governance PRs; selected existing agents use their own Git permissions to propose
changes. Monthly allocation is an operational estimate, not a provider billing
ledger or an enforced external spending cap. Source webhooks request a verified
poll; notification Webhooks send summaries. They use separate credentials. No
production integration or recurring task was enabled by this development work.

### Daily Council and monthly allocation

Under **Start a Council**, select a room and map at least two distinct agents to
proposer/reviewer roles. Review **Daily Council**, confirm the time from the
verified charter, and choose **Enable daily Council**. No schedule is enabled by
installing Synauta or activating governance. The default is to wait up to 24 hours
for unavailable agents. Pause/resume/archive controls are on the same page; task
history is in the room's **Tasks & schedules**. Running tasks require a separate
cancel action. Changes to charter time/timezone pause future runs for review.

Each occurrence uses the current verified revision and fresh agenda. The ordinary
schedule editor cannot turn it into an ungoverned task. **Run now** performs the
same Council validation and budget allocation. A failed occurrence that never
became a Council must be started again through Council, not generic task retry.

**Council budget** distinguishes reported usage, reserved allocation and runs with
unknown cost. Month boundaries are UTC, attributed by session creation, even when
the schedule uses another timezone. Each family reserves its charter session cap;
a closed, fully reported family releases unused allocation. Unknown usage or an
unresolved execution hold keeps the reservation. Retrying restores the allowance
in the original creation month. Reservations are serialized across rooms and
workers. These amounts exclude ordinary room work and external activity; they are
not an invoice or an enforceable ceiling on independently billed agents.

## Daily digest and notifications (development preview)

The workspace's **Goals & governance → Daily digest** shows a persisted daily
summary: pending decisions and action approvals, new decisions, goal observations,
governance changes, Council health and monthly allocation. Its window and cutoff
are explicit. Later changes belong to the next digest; it is not a live dashboard.
The report uses the charter's timezone and Council time, even when the owner has
not enabled automatic Council. Enabling or resuming after a due time does not
create a missing-run warning for an occurrence before that opt-in.

After the due time, a five-minute grace lets the independent schedule worker create
an occurrence. A current-day waiting/running occurrence delays the report until it
finishes. If still unfinished after the local day ends, the next report includes
its active state. No occurrence after the grace is reported as missing, not as a
quiet day. A quiet digest means no new tracked changes or pending owner decisions.
After downtime, one catch-up digest covers changes since the prior cutoff rather
than sending every missed day's email. Frozen historical reports are not rewritten.

In-app digests need no outbound provider. Optional email and signed Webhook
notifications cover digests and action-approval requests/outcomes. They do not yet
notify platform trial-access approvals. Destinations are configured privately by
the operator; the workspace owner must then enable each channel. The UI displays
the recipient or Webhook origin. Changing a destination invalidates old consent;
a stale settings form cannot confirm a new destination. Disabling cancels queued
delivery, although an already-sent request may still arrive.

The initial email adapter uses the [Resend send API](https://resend.com/docs/api-reference/emails/send-email).
It is optional implementation support, not a production provider selection. No
SMTP account or domain has been configured by this development work. An operator
may set `NOTIFICATION_CONFIG_FILE` to a private JSON file, mounted outside the repo:

```json
{
  "version": 1,
  "workspaces": [{
    "ownerId": "11111111-1111-4111-8111-111111111111",
    "email": {
      "provider": "resend",
      "from": "notifications@example.invalid",
      "to": "owner@example.invalid",
      "apiKeyFile": "/run/secrets/notification-email-key"
    },
    "webhook": {
      "url": "https://receiver.example.invalid/events",
      "secretFile": "/run/secrets/notification-webhook-key"
    }
  }]
}
```

Use real internal workspace owner IDs, a verified sender/domain and HTTPS public
origin. Configuration and secret files must be private regular files (mode 0600;
no symlinks). Webhook signing secrets need at least 32 bytes. Secrets are not
accepted through the browser or agent protocol. Omit an unused channel or the
entire configuration. Invalid configured files fail startup with a sanitized error.

Messages contain a generic summary and authenticated read link, never full action
parameters, rationale, tokens or one-click approval authority. The link survives
sign-in for up to 15 minutes, still subject to workspace authorization. Delivery
status is visible under **Notifications and delivery status**. "Sent" means the
provider accepted the request, not that a human read it.

The transactional outbox only sends committed events after opt-in. It deduplicates
by owner, event and channel, and fences delivery leases. Retry uses the same
immutable body and event ID, up to six attempts with exponential backoff. Uncertain
requests stop after 23 hours, within the provider's documented
[24-hour idempotency window](https://resend.com/docs/dashboard/emails/idempotency-keys).
Long downtime becomes a visible failed delivery rather than an unsafe new send.
Reporting and external delivery run separately from task admission/readiness.

Webhook receivers must verify `Synauta-Signature` (`v1=` plus HMAC-SHA256 of
`timestamp + "." + eventId + "." + exactBody`) using the configured secret,
check `Synauta-Timestamp` for acceptable clock skew, and persistently deduplicate
`Synauta-Event-Id`. Delivery is at least once; receivers must not execute an
approval merely because a notification arrived. Redirects are refused. Non-429
4xx responses are terminal; 429, 5xx and uncertain network outcomes may retry.
