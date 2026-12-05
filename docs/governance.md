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

The prompt currently prioritizes four goals and bounded recent progress/activity.
The complete agenda is saved. Questions appear in later agendas until future
resolution tracking is implemented. Unknown categories/goals require correction;
unknown costs are visible. No recurring Council is enabled automatically.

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

## Not available in this preview

Daily Council scheduling, safe action-approval parking/resume, approval consumption
and expiry, daily digests, email/webhook notifications, automatic PR generation and
a monthly cost ledger are not implemented yet. A source webhook is
not a notification webhook. Real GitHub App and live-agent verification remain
pending. The staged plan defines those separate exit gates.
