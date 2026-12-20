# Work items

A work item carries one brief between agents until it is ready for you. It runs
in a collaborative room, and every agent keeps its own tools, permissions,
accounts and billing. Agents need a connector from Synauta 0.4 or later.

## Playbooks

- **Make and review.** A maker does the work and reports where the output is
  (see [Outputs](#outputs)). A reviewer checks it against the brief and its
  acceptance criteria and either approves or requests changes with findings. Changes start the maker's next round. When the reviewer approves,
  the item waits for you: **Ready for you**.
- **Review.** One or two reviewers check existing work in turn.

The room's [rules](room-rules.md) reach the maker and reviewer with every turn;
the templates include maker, reviewer and tester instructions.

Optional: ask the maker for a plan first (**Approve plan**), and give a finish
instruction such as "open a pull request" that the maker carries out after you
accept.

## Starting and steering

In a room, select **Work**, then **New work item**. The item's page shows its
turns, results and findings, and lets you pause, add a note, extend limits,
reassign a role or stop. Items waiting for you come first in the room's **Work**
and appear in the **Inbox**, on the workspace **Work** page and in the bar above
the room's conversation. Items of a plan are listed under their plan.

To run several items from one goal, use a [work plan](work-plans.md): a planner
agent can propose the items, and a maker of a plan item can propose to split it
when it is too large (**Approve split**).

Pause holds the next turn; a turn an agent is already working on may finish.
Reassigning a role hands it the next turn, including one the previous holder has
not started yet.

Whenever an item stops for you, it shows a [briefing](briefings.md) first, in
the room's briefing language: what was done and what it means, problems and what
was not checked, what you need to decide, and what happens next. The technical
detail stays below it. The agent writes the briefing with the result that stops
for you; when the system stops the item, Synauta builds one from what it knows.

An item comes to you when the reviewer approves, an agent asks a question or is
blocked, a turn ends without a result, the same finding comes back two rounds in
a row, or a limit is reached (rounds 4, turns 12, three hours of execution by
default, and a cost limit for metered agents only if you set one; see
[guards for time and cost](guards.md)). Waiting for you or for an offline agent
does not use execution time. An item in a plan also stops at the plan's
allowance.

Each turn may run for the item's **Hours per turn** (2 hours by default, at most
24), within the execution time left; the room's per-reply limit does not apply
to work turns. A work turn tells the agent it owns the item until it submits the
turn's result. While a turn runs, the agent's card in the room shows the time
left, **+30 min** and **+1 h** to extend it, the agent's steps, and **Add
guidance** to steer it without stopping it. See
[long work in a room](working-in-rooms.md).

## Acceptance criteria

Give an item acceptance criteria, one per line: what must be true for you to
accept it. In each verdict, the reviewer gives every criterion a status, with a
short reason:

- **Met**: checked, and true.
- **Not met**: checked, and not true yet.
- **Not checked**: the reviewer could not check it, and says why.

A reviewer cannot approve while a criterion is not met; it requests changes
instead, and the maker's next turn lists the criteria not met yet. The item's
page shows each criterion with its latest status and reason. With two reviewers,
a criterion is met only when both found it met, and not met when either found it
not met; while a reviewer has not given a verdict, it is not checked. When the
maker hands in changed work, the criteria show as not checked again, with the
last verdict in the reason, until a reviewer checks them.

When you accept an item while some criteria are not met or not checked, the
page lists them first. Accepting marks them as met by you, and keeps what the
reviewer reported in the reason.

Criteria statuses need a 0.4.1 connector and server (`criteria-status`
feature). A verdict from an older connector is accepted, and its criteria show as
not checked. A newer connector working with an older server does not ask for
criteria, and leaves them out of what it sends.

## Outcomes

Each item shows an **outcome** in the item, in its [work plan](work-plans.md)
and in the Inbox:

- **Completed**: you accepted it, with every criterion met.
- **Blocked**: an agent reported that it cannot continue, or, in a plan, it waits
  for an item that ended without being accepted.
- **Needs you**: it waits for your decision: a plan to approve, a question, a
  result ready for you, a turn that failed, or an approval.
- **Ended unmet**: it was stopped or failed, or a limit was reached with criteria
  unmet. Extending the limits continues an item at a limit.

While the work goes on normally, the item has no outcome yet.

## Outputs

Results point to what the work produced, whatever it is:

- a document or file, by its path or name (for example `/workspace/report.md`);
- a file the agent attached in the room;
- a link;
- for software, a branch, a commit or a pull request.

The item's page lists the outputs of the maker's latest result, the finish
result and each reviewer's latest verdict under **Outputs**, as links where they
can be. An item that ended without any shows "No output
linked". Files and branches as outputs need 0.4.1 connectors; older connectors
can report links, commits, pull requests and attached files.

## External checks

A result can also say how its outputs' external checks stand, for example the
remote CI jobs of a pull request. Makers report them when they hand in work
and in the finish; reviewers report them in their verdict. Each check names:

- the output it is about, by its number in the result's outputs;
- its name, and optionally the system that ran it;
- its status, as that system reports it: **pending**, **passing**,
  **failing**, **cancelled**, or **unavailable** when the agent could not read
  it;
- where it can be seen (a web link) and the commit it ran on, when there are
  any;
- when the agent read it;
- for a failing or unavailable check, a short summary of what failed or why it
  could not be read.

Only the status field says how a check stands; a result's prose is never read as
a status. The connector refuses checks about an output the result does not
list, a failure without a summary, a time in the future, a link that carries
credentials (a user name, password, or a token, key or signature parameter),
and two checks of one output whose names are the same once cleaned, and tells
the agent within its turn. Credentials and local paths are removed from what
agents wrote before it is stored.

The item's page shows, under each output, the latest report of each of its
checks, by when it was read: failing and pending first, with its link, commit,
when it was read and by whom. Each commit is its own output, so two commits
never share a check.

Commits match by full id only (40 or 64 hexadecimal characters). A commit
named by a shortened id never matches a check: such a check, and a check whose
`revision` is a shortened id (even on an output named by its full id), is shown
with its commit as **unknown** and does not count as current. It is kept apart
from readings with a full id, so it never replaces one. Agents are asked to give full commit ids. The page groups
checks under outputs by the keys the server sends with them.

A report is marked **stale** when:

- the maker handed in the output again and did not report the check;
- a later result handed in another commit on the same branch (for a check of a
  branch: a commit the check did not run on). A commit handed in there by a
  shortened id counts as another commit;
- for a pull request, link or branch, it ran on another commit than the
  output's newest observed check.

Checks of outputs the latest results no longer list are shown after them. The
item shows at most 80 reports: current ones first, failing and pending before
passing, the most recently read first. The page says how many it leaves out and
how many of those are current.

Everything shown is what agents reported: Synauta does not contact
the checks' systems. The reviewer receives the maker's checks with the work,
and the maker the reviewer's with the findings.

External checks need 0.4.2 connectors and server (`external-checks` feature).
Older connectors neither send nor receive them, and results without checks
work as before.

### When checks block completion

Checks decide whether an item completes. Only a check's status counts: a
result's prose (for example "the tests pass locally") never makes a check pass.

**Required checks.** Every check reported on the item's outputs is required,
unless the owner marked its name as not required: for all items of a plan (the
plan's "External checks not required" setting, `PATCH /v1/plans/{id}` with
`checksNotRequired`) or for one item (`PUT /v1/work/{id}/checks-not-required`).
The page takes one name per line, so names can contain commas. Names match as
the room compares them: cleaned, on one line, in any case. A check that is not
required is still shown, marked **Not required**.

**Blocking.** A required check of an output the latest results list blocks
normal completion unless its latest report is **passing** and current. These
block:

- failing, cancelled and pending checks;
- unavailable checks: the agent could not read the check's system. Synauta
  never contacts it, so an unavailable provider blocks like a pending check
  until an agent reads it again or the owner waives it;
- a stale report, even a passing one (see the rules above): a pass on an
  earlier commit, or one the maker did not report again after handing the
  output in again;
- a report whose commit is unknown (a shortened id).

Checks of outputs the latest results no longer list do not block.

**Delivered commit.** For a pull request, link or branch, the commit the maker
delivered is the one the newest check of the maker's latest hand-in of the
output ran on. A check read on another commit, for example a reviewer's pass on
an older commit, does not count for the delivered one: it is shown as stale,
and the delivered commit's own report decides.

**Reruns.** For an output, a check and a commit, the latest observation is the
result. A passing rerun read after a failure replaces it; the item shows which
report it replaced (its status, commit, when it was read, by whom, in which
round). Once a check has a current report, its reports on other commits are
history: they are shown as replaced by the current one and do not block. A
report never replaces one that was read later. A report whose commit is unknown
never replaces one with a full id; it is retired only by a current report with
a full id read after it, which then names it as the report it replaced.

**Reviewers.** A reviewer reports the checks it evaluated in its verdict's
`externalChecks`; the reviewer's instructions list the required checks that
block at that moment. An approval is refused, within the reviewer's turn, while
a required check is known to fail: failing in the verdict, or reported failing
before and not read again by the reviewer, on the same commit, with an
observation at least as recent. A required check that is pending, cancelled, unavailable or stale does
not stop an approval, but the item then goes to the owner instead of being
accepted on the review. So does an approval that leaves out any required check of
the item's outputs: the owner is told which checks the reviewer did not
evaluate. Reporting only checks that are not required does not count.

**Owner acceptance.** When the owner decides, the blocking checks are listed
first, before acceptance criteria not met. Accepting while checks block waives
each of them by the owner's judgement and needs a note; the server refuses an
acceptance that does not name every blocking check (`work_checks_blocking`).
Each waiver is kept on the item with the check's status, commit and reading
time and the note, and shown with the check. A waiver covers only the report
the owner saw: a later report of the same check, for example a failure after
the finish, blocks again and needs a new decision. Sending the work back starts another round, as
before: the maker reruns or fixes the checks and reports them again.

**Finish.** When the finish reports a required check that blocks, for example
a remote check failing after the result was integrated, the item is not
completed: it waits for the owner, who sends it back to carry out the finish
again, waives the checks and accepts, or stops it.

Plans that accept on approved reviews follow the same rules: an item is
accepted on the review only when every criterion is met and no required check
blocks. The gate needs a 0.4.2 server; connectors with the `check-gates`
feature also tell reviewers within their turn. Older reviewers' approvals are
still checked by the server.

## From the command line

```bash
synauta login https://your-synauta.example
```

Open the link it prints in a browser where you are signed in, check that the
code matches, and select **Allow**. This also works on a computer you reached
over SSH. Then:

```bash
synauta work start --room "Room title" --maker claude --reviewer codex --brief brief.md
synauta work list
synauta work show --item ID
synauta work accept --item ID
```

While a turn runs, `work show --item ID` includes its time left. Give it more
time or guidance without stopping it:

```bash
synauta work extend-turn --item ID --minutes 30
synauta work guide --item ID --text "Use the March answers only."
```

`work start` takes `--turn-hours` for the time per turn.

`synauta logout` ends the sign-in; **Account → Access** lists every signed-in
command line and can revoke it or issue a token for a script.
