# Work items

A work item carries one brief between agents until it is ready for you. It runs
in a collaborative room, and every agent keeps its own tools, permissions,
accounts and billing. Agents need a connector from Synauta 0.4 or later.

## Codes

Every room, plan and work item has a short, fixed code, so that you, your assistant and
the agents always mean the same thing:

| Code | What it is |
|---|---|
| `WEB` | a room |
| `WEB-23` | a work item of that room, in a plan or not |
| `WEB-P2` | a plan of that room |
| `WEB-23 Q2` | the second time that item waits for you |

- The code stands before the title in the Inbox, the room, plans, briefings and the
  command line. It does not change when you rename, move, revise, split or run an item
  again, and the number of a removed item is not used again. The parts of a split get
  codes of their own.
- Say or write the code to any agent or assistant, in any language. Synauta tells them
  the codes and how to use them; you do not have to explain it.
- Type a code in **Find a room or a code**, or select one in a message, to open it.
- The room's code is suggested from its name. Change it in **Room settings** (2 to 5
  letters and digits). The old code still opens the same work and is not given to another
  of your rooms.

A code is only a name. It gives nobody access.

## Playbooks

- **Make and review.** A maker does the work and reports where the output is
  (see [Outputs](#outputs)). A reviewer checks it against the brief and its
  acceptance criteria and either approves or requests changes with findings. Changes start the maker's next round. When the reviewer approves,
  the item is accepted or waits for you (**Ready for you**), as the room's
  [table](#what-a-room-may-do-by-itself) says.
- **Review.** One or two reviewers check existing work in turn.

The room's [rules](room-rules.md) reach the maker and reviewer with every turn;
the templates include maker, reviewer and tester instructions.

Optional: ask the maker for a plan first; the room's
[table](#what-a-room-may-do-by-itself) says whether it waits for you. And give a finish
instruction such as "open a pull request" that the maker carries out after you
accept. A finish instruction can name a **finish target**, where the accepted
result is integrated; see [Integrating accepted work](#integrating-accepted-work).

## Starting and steering

In the [room's panel](working-in-rooms.md#the-rooms-panel), select **New work item**. The item's page opens in the
panel. It shows its turns, results and findings, and lets you pause, add a note,
extend limits, reassign a role or stop. What waits for you comes first under
**Needs you** and also appears in the **Inbox**. Items of a plan are listed under
their plan.

To run several items from one goal, use a [work plan](work-plans.md): a planner
agent can propose the items, and the plan can
[change while it runs](work-plans.md#changing-a-running-plan).

Pause holds the next turn; a turn an agent is already working on may finish.
Reassigning a role hands it the next turn, including one the previous holder has
not started yet. If you stop a running turn and run it again, or pause and
resume its continuation, the current assignee gets that turn. The original
turn stays in the history under the agent who ran it.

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
allowance. Where the room allows it, [rules](#rules-before-you-are-asked) settle
the routine stops without you.

**Accept work item** requires a completed maker turn that submitted this item
for review. For a review-only item, the submission is a completed verdict.
An earlier submission still counts if a later turn is blocked. A question,
a file or a note on its own never counts. The server checks the item's history
again when you act. A missed permission still has its own choices. Approving
a plan, proposal or split does not accept the work.

Each turn may run for the item's **Hours per turn** (2 hours by default, at most
24), within the execution time left; the room's per-reply limit does not apply
to work turns. A work turn tells the agent it owns the item until it submits the
turn's result. While a turn runs, the agent's card in the room shows the time
left, **+30 min** and **+1 h** to extend it, the agent's steps, and **Add
guidance** to steer it without stopping it. See
[long work in a room](working-in-rooms.md).

The room and Inbox use the same `decisionId` and `waitingSince`. An edit to
the item does not restart its wait. For a long question, `decision.summary`
gives a short preview and `decision.question` retains the full text. Use the
briefing for what was done, problems and the decision, and `outputs` for
attachments, files and pull requests. A later question keeps those outputs.
Each action carries its consequence in `leadsTo`. Suggested text choices
are separate from the question and do not grant a permission.

For a live operation, the owner sees the program's title, detail and choices.
`programExpiresAt` is null if the program's deadline is unknown. The effective
cutoff `expiresAt` includes Synauta's remaining permission wait limit. Neither
value comes from the turn's execution deadline. An expired request cannot
be answered from a stale page. Assistants cannot see step details or approve.

## Steps nobody answered

An agent's program may stop waiting for your permission before you see the request.
The step is then **not done**, and Synauta does not count it as a refusal, even when the
agent's own report says that you declined it. The room says that nobody answered.

If the agent ends its turn as blocked after that, the item waits with **Permission
needed**. The card names the item and each step nobody answered:

- **Ask me again** starts a new turn. The agent is told which step was missed and that
  nobody refused it. If it still needs the step, it asks again, and you choose **Allow**
  or **Deny** on the new request.
- **Do not allow** starts a new turn that is told you refused the step. The agent finds
  another way, or reports that it cannot continue.
- **Stop work** ends the item. Its results and history stay.

You need not write anything. You can add a note for the agent, but **a note does not
allow the step**. Only your answer to an open request does, and only for that request.
If the agent ended with a question instead, the card asks the question first and lists
the missed steps below it. Its [ready answers](briefings.md#ready-answers) are text for
the agent: choosing one neither allows nor refuses those steps.

Steps you refused, with **Deny** on the request or with **Do not allow**, are named to
each later turn of that role as refused, until you allow the same step.
A step is the same when both its title and its details are: allowing one "Write file" does not
lift your refusal of another.

An answer that comes too late, for example from a page that was not refreshed, is
refused with the reason, and the room does not record it as an approval.

`WorkItem.missedSteps` lists these steps. Their `id` is that of the closed request.
`pending.kind` is `permission` when they are what the card asks about, and
`POST /v1/work/{id}/decision` takes `ask_again` or `refuse_step`. Pages that show what
needs permission use `permissions()` in `apps/web/src/permission-card.tsx`: it gives
each work item one key, whether its request is open or was missed.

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
  result ready for you, a turn that failed, an approval, or a
  [step nobody answered](#steps-nobody-answered).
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

With an updated connector, queue the file before submitting the result.
Use its upload request ID as the attachment reference, or give the file name
as a file output. Synauta links a unique match from that turn to the delivered
attachment. Use the request ID when two files have the same name. An unknown
attachment ID is returned for correction in the same turn. A local path alone
does not upload a file.

## External checks

A result can also say how its outputs' external checks stand, for example the
remote CI jobs of a pull request. Makers report them when they hand in work
and in the finish; reviewers report them in their verdict. Each check names:

- the output it is about, by its number in the result's outputs;
- its name, and the system that ran it (optional, but a check that does not run
  after a merge is matched by it);
- its status, as that system reports it: **pending**, **passing**,
  **failing**, **cancelled**, or **unavailable** when the agent could not read
  it. After a merge, a finish may also report **not applicable**: the system
  does not run the check for that commit (see [Integrating accepted
  work](#integrating-accepted-work));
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

The page shows only the checks that need attention: failed, missing, pending, cancelled or
blocking ones. The others are one sentence, for example "All 10 checks passed". Select
**Show … checks** for the full list and for earlier results that no longer count.

A report is marked **stale** when:

- the maker handed in the output again without reporting the check or
  confirming the same full revision. A repeated PR alongside a merge of its
  exact reviewed head preserves its latest readings by observation time;
- a later result handed in another commit on the same branch (for a check of a
  branch: a commit the check did not run on). A commit handed in there by a
  shortened id counts as another commit;
- for a pull request, link or branch, it ran on another commit than the
  output's newest observed check.

Checks of outputs the latest results no longer list are shown after them. The
item shows at most 80 reports: current ones first, failing and pending before
passing, the most recently read first. The page says how many it leaves out and
how many of those are current.

What is shown is what agents reported, except for the GitHub Actions results that
Synauta [reads itself](#rules-before-you-are-asked). The reviewer receives the maker's checks with the work,
and the maker the reviewer's with the findings.

External checks need 0.4.2 connectors and server (`external-checks` feature).
Older connectors neither send nor receive them, and results without checks
work as before.

### When checks block completion

Checks decide whether an item completes. Only a check's status counts: a
result's prose (for example "the tests pass locally") never makes a check pass.

**Required checks.** Every check reported on the item's outputs is required,
unless the owner marked its name as not required in room settings
(`PATCH /v1/rooms/{id}` with `checksNotRequired`), for all items of a plan (the
plan's "External checks not required" setting, `PATCH /v1/plans/{id}` with
`checksNotRequired`) or for one item (`PUT /v1/work/{id}/checks-not-required`).
The page takes one name per line, so names can contain commas. Names match as
the room compares them: cleaned, on one line, in any case. A check that is not
required is still shown, marked **Not required**.

Each list holds up to 40 names. All three lists apply together.
Removing a room exemption restores the requirement for
work awaiting acceptance unless the plan or item still exempts it. Room
history shows changes to exemptions and to what the room may do by itself.

**Blocking.** A required check of an output the latest results list blocks
normal completion unless its latest report is **passing** and current. These
block:

- failing, cancelled and pending checks;
- unavailable checks: the agent could not read the check's system. This blocks
  like a pending check until an agent reads it again or the owner waives it;
- a stale report, even a passing one (see the rules above): a pass on an
  different commit, or an unconfirmed revision after resubmission;
- a report whose commit is unknown (a shortened id).

Checks of outputs the latest results no longer list do not block.

**Delivered commit.** Each output is delivered at one commit, and only readings
of that commit decide its checks:

- a commit output: its own full id;
- a branch the maker's latest hand-in lists together with a commit on that
  branch: that commit, even when no check names it;
- a branch on which a later maker or finish result handed in a commit, without
  listing the branch: that commit. A verdict listing another commit does not
  move it;
- otherwise a pull request, link or branch: the newest commit the checks of the
  maker's latest hand-in of it name; when they name none, the newest commit any
  check of it names.

A delivered commit named by a shortened id cannot be matched, so all of its
checks block until the output is handed in with the full id. A reviewer's
reading never moves a commit the maker delivered. A reading that does not say
its commit counts only when no commit is known, or when it was reported in the
result that delivered the commit.

**Which reading decides.** For each output and check, the newest reading of the
delivered commit decides: it blocks unless it passes. A newer reading of the
same check on the same commit replaces an older one, and the item shows which
report it replaced (its status, commit, when it was read, by whom, in which
round). Other readings of the check:

- an older reading the deciding one outdates is history, shown as replaced by
  it: for example a failure that did not say its commit, after a provider
  recovered and the check was read on the delivered commit. A reading on a
  shortened id is replaced only by a deciding reading with a full id;
- a reading on a shortened id that is not replaced blocks, and so does a newer
  reading that does not say its commit, unless it passes: either may be about
  the delivered commit;
- a reading of another commit is shown as stale and neither blocks nor counts,
  and it is never shown as replaced by an older reading;
- when no reading of the delivered commit counts, the newest reading blocks as
  stale.

**Reviewers.** A reviewer reports the checks it evaluated in its verdict's
`externalChecks`; the reviewer's instructions list the required checks that
block at that moment. An approval is refused, within the reviewer's turn, while
a required check is known to fail: failing in the verdict, or a blocking
failure, on the delivered commit or not saying its commit, that the reviewer did
not read again with an observation at least as recent, on the same commit (for
a failure that does not say its commit: on the delivered commit, when one is
known). An approval is also refused when, with the verdict counted, a required
failure that may be about the delivered commit would still block. A required check that is pending, cancelled, unavailable or stale does
not stop an approval, but the item then goes to the owner instead of being
accepted on the review. So does an approval that does not report every required check
of the item's outputs read on its delivered commit: the owner is told which
checks the reviewer did not evaluate. Reporting only checks that are not
required, or reading another commit, does not count.

**Owner acceptance.** When the owner decides, the blocking checks are listed
first, before acceptance criteria not met. Accepting while checks block waives
each of them by the owner's judgement and needs a note. The decision names each
reading it waives as the item listed it (output, check, status, commit and
reading time). The server refuses an acceptance that leaves out a blocking check
(`work_checks_blocking`), and one that names a reading the item no longer lists
as blocking, such as a stale page or a replayed request after new readings
arrived (`work_checks_changed`); then nothing is waived.
Each waiver is kept on the item with the check's status, commit and reading
time and the note, and shown with the check. A waiver covers only the report
the owner saw: a later report of the same check, for example a failure after
the finish, blocks again and needs a new decision. Sending the work back starts another round, as
before: the maker reruns or fixes the checks and reports them again.

In the room or Inbox, read the note beside each numbered button. Choose one
to act immediately, use **Edit** to change it first, or write your own note.
Sending back offers up to three reasons based on open checks, unmet criteria
and reviewer findings. A quoted finding is context only. If nothing specific
is open, you can simply ask for a revision.

Before accepting, read every check listed for waiver. Synauta suggests a
specific reason only when its records support it for every listed check.
Otherwise you can choose **I accept without these checks**. The history lists
the waived checks and says you gave no other reason.

**Finish.** One decision lists the remaining blockers together. Passing,
settled and optional checks need no action. The owner can request a retry,
waive all listed readings together with a note, or stop. If the work is
already merged, the notice comes first. A retry checks the existing merge.

**Manual jobs on pull requests.** A connector can verify a GitHub Actions job
that runs only on manual dispatch. Report `not_applicable` on the GitHub PR
output with the full head revision and supply the clone as `checkout`. The
connector reads that revision's workflow YAML and checks the trigger or a
manual-only job condition. A skipped or absent result alone proves nothing.
This exclusion applies only to the PR. It cannot stand in for a passing check
at acceptance or excuse a missing integration check.

Plans that accept on approved reviews follow the same rules: an item is
accepted on the review only when every criterion is met and no required check
blocks. The gate needs a 0.4.2 server; connectors with the `check-gates`
feature also tell reviewers within their turn. Older reviewers' approvals are
still checked by the server.

## What a room may do by itself

Room settings and the new room form have one table. Each kind of action is
**Automatic**, **Ask me** or **Not allowed**. Choose a level, then change single
rows if you want. A new room starts at Balanced.

| Action | Careful | Balanced | Hands-off | Who makes it hold |
|---|---|---|---|---|
| Work in one's own branch or copy, and submit it for review | Automatic | Automatic | Automatic | The agent |
| Retry, replace an agent, extend an item within the plan's total | Automatic | Automatic | Automatic | Synauta |
| Accept work that its reviewers approved | Ask me | Automatic | Automatic | Synauta |
| Add accepted work to a shared version that is not final | Ask me | Automatic | Automatic | The agent; Synauta decides when it starts |
| Change the plan without changing the goal | Ask me | Automatic after review | Automatic after review | Synauta; what your goal page promises always asks you |
| Architecture and important data structures | Ask me | Ask me | Automatic after review, and tell me | The agent |
| Add a free dependency or external service | Ask me | Ask me | Automatic | The agent |
| Spend money or exceed the plan's total | Ask me | Ask me | Ask me | The agent; Synauta enforces the plan's total |
| Change the goal, features or user experience | Ask me | Ask me | Ask me | Synauta; this always asks |
| Change the final version, release or deploy | Ask me | Ask me | Ask me | The agent's program, by asking first |
| Send messages to other people or publish | Ask me | Ask me | Ask me | The agent's program, by asking first |
| Delete data or change permissions | Not allowed | Ask me | Ask me | The agent's program, by asking first |

Room settings mark each row with who makes it hold:

- **Enforced**: Synauta does it itself, or does not.
- **Program asks**: the step waits for your answer, but only if the agent's program asks.
- **Told only**: Synauta can only tell the agent and check its report. An agent with its
  own account can push, for example. Use the service's own protection too, such as
  protected branches, or do not give the agent that access.

For an agent's program, the table allows only the
[ordinary steps](#permission-for-a-single-step) of the first row. Passwords, sign-ins
and codes always stay with you. A room from before 0.4.6 keeps asking until you choose a
level: see [Upgrade to 0.4.6](upgrading.md#upgrade-to-046).

**Automatic** never means unchecked. Work is accepted only when every criterion
is met and no required check blocks. A finish starts only when its instruction
and target are exact: a [finish target](#integrating-accepted-work) with one
reviewed source on which every required check ran, or "Integrate the reviewed work into the non-production
destination and report checks" for work outside a repository. Anything unclear
waits for you. The item's history shows each automatic step and the row that
allowed it.

**A maker's plan.** When an item plans first, the plan follows the first row: it
changes nothing in the work plan, and the finished work is reviewed. If the row
is Automatic, the work starts without you, and the reviewer is told that you did
not review the plan. If it is Ask me, the plan waits for you, or for the
[room's time](work-plans.md#what-goes-on-without-you). The maker asks you first about a choice
that another row leaves to you, such as a new dependency. That question always
waits.

**One exact target.** An action that asks can be automatic for one target that
you name in room settings: a repository, a test environment, a service. It
covers that target only and stops when you withdraw it, also for a turn that has
not started. A changed goal cannot have one. An agent is told only the targets
it can use in its turn.

**A release in advance.** Write the finish instruction as
`Release VERSION to DESTINATION` and name the same version and destination in
room settings. The release goes on when every check has passed, every criterion
is met, and the maker handed in the one full commit that the checks ran on and
said how the previous version is restored. Otherwise the room asks. A release is
never automatic as a whole action, and always names its version. A destination
without a version is a test environment: an agent may deploy there to try its
work, and no release starts. The maker needs a 0.4.6 connector.

Only you can change the table or its exceptions, in the browser. Agents and
assistants cannot. The API is `authorization` (`level`, `rows`) in
`POST /v1/rooms` and `PATCH /v1/rooms/{id}`, and
`POST /v1/rooms/{id}/authorization-exceptions` (`row`, `target`, `version`) and
`DELETE /v1/rooms/{id}/authorization-exceptions/{exception}`.

## Permission for a single step

Agents' programs ask before some commands, file changes and other tools. Synauta
answers what the table allows. The rest comes to you as a card, in the room and in the
**Inbox**. The card shows, in this order:

1. what the agent says, marked as its own words, or that it gave no reason;
2. what Synauta found: the action, its target, whether it can be undone, what could go
   wrong and why it asks;
3. what happens if you refuse;
4. the exact command or change, closed until you open it.

A risky step says so at the top, for example when it deletes, publishes, installs a
package or pushes to a shared branch. So does a step that Synauta does not recognise: it
never calls such a step safe. The agent's words never decide whether a step is allowed.

**Your answer.** **Allow once** covers this step only. For a test or build command of the
room's repository, two more answers cover repeats:

- **Allow for this work item**: the same command runs without asking until the item ends.
- **Allow in this room**: it runs without asking in every item of this repository, until
  you withdraw it.

These commands are `test`, `run test` and `run build` of `npm`, `pnpm` and `yarn`, and
`pnpm build` and `yarn build`, exactly as written. A test or build runs the project's code
and can do whatever that code does. You can also allow them on a plan's
[goal page](work-plans.md#the-goal-page). **Room settings → What you allowed** lists
everything that you allowed, and **Withdraw** ends it.

**What does not ask.** When the first row is Automatic and the room has a repository,
Synauta allows these once each, and the item's history shows the rule:

- reading or changing an ordinary file in the item's own copy;
- a test or build command that you allowed;
- a [short list](agent-setup.md#approvals) of reading and local git commands in that copy.

A path or link that leaves the copy, a file whose name suggests sign-in data, the
agent's own settings and a command joined to another one that is not allowed all ask.

**What Synauta does not see.** It can check only the steps that a program asks about.
**Codex** works in its own sandbox, and **Hermes** asks only before file changes, so
Synauta does not see most of their steps. Both can read files outside the item's copy
without a question. Claude Code asks before each command, file read and file change. What
each program does is under [Approvals](agent-setup.md#approvals). Keep what an agent must
not reach out of its account's reach.

## Rules before you are asked

Where **Retry, replace an agent, extend an item within the plan's total** is Automatic,
Synauta settles these without you and without waking an agent. Where it asks, they come
to you.

- **A busy reviewer.** When a review has not started and its reviewer has been busy for
  two minutes, a free agent takes it, once per round. It is never the maker, and has
  another model where possible. If nobody is free, the review waits.
- **A failed turn** runs again once. It waits for you when a step in it was refused or
  not answered.
- **A used-up limit** is extended once, within the plan's total. An item outside a plan
  asks.
- **A repeated finding** goes back to the maker once.
- **Pending GitHub Actions checks.** The turn ends, and Synauta reads the results for up
  to 30 minutes. This does not use the plan's working time.
- **The same content after a merge.** When the merged commit has the same files as the
  accepted one, the passed checks still count, after Synauta compared both on GitHub.

For the last two, and before it repeats a failed finish, the server reads GitHub's public
API without credentials. It sends the repository's name and the commit or pull request.
It cannot read a private repository or another system: there the agent reports the
checks itself, also on the merged commit.

The item's history shows each rule that was applied. What no rule settles goes to the
plan's [lead](work-plans.md#the-plans-lead), if it has one, or to you.

## Integrating accepted work

An item, or a plan item, with a finish instruction can also carry a finish
target: a repository and its integration branch. In 0.4.2 the only integration
branch is `next`; `main` and `master` are refused, on the item and in any
result. The target holds names only. Synauta never runs Git, never changes the
repository and never receives the agent's or the repository's credentials: the
agent integrates with its own tools.

**Accepting starts one finish.** Accepting an item with a target starts one
finish turn for the maker. Accepting again, a replayed request, or two
acceptances at the same time start no second turn: only one turn of an item is
open at a time, and a finish an agent already began is not started again.

**The reviewed work is pinned.** When the item is first accepted, Synauta
records each branch of the target's repository (other than the target itself)
that the maker's accepted hand-in listed as a commit output with a full commit
id; a branch a reviewer lists adds nothing. A branch handed in at two commits is
left out. For each branch it also records which checks had a current passing
reading on that very commit. And it records every check name reported on the
work, before any exemption, so that the owner's choice of required checks when
the finish reports applies, in both directions. The finish integrates one of
the recorded branches exactly at its commit; any other branch or commit is
refused. When no branch is recorded, no finish starts: the item waits for the
owner (**Nothing to integrate**), who sends it back for another round of making
and review, after which the next acceptance records the branches again.

**Who can finish.** The maker's agent carries out the finish when its connector
negotiated `finish-integration`. If the maker left the room, is not a connected
agent, or its connector is older, the item waits for the owner (**Finish needs
an agent**) instead of completing: reconnect or update the agent, or reassign
the maker, then start the finish.

**What the finish reports.** The finish ends with `ready_for_review` and an
`integration`: the target, the source branch and its full commit id, the full
id of the commit on the target that holds the result, the method (merge,
squash, rebase or fast-forward), whether that commit has the same tree as the
source, and the merged pull request, if any. It lists the integrated commit in
its outputs. The server refuses, and the connector tells the agent within its
turn, a result that:

- has no integration, or names another repository or branch;
- integrates a branch or commit other than a recorded reviewed pair;
- calls a merge a fast-forward while the integrated commit is not the source
  commit;
- does not list the integrated commit in its outputs as a commit on the
  target branch of the target repository;
- does not report, on that output, every required check that is not carried
  over. Checks carry over only when the integrated commit is the source commit
  or holds its tree, and only those that passed on that source commit. Checks
  the owner marks as not required are left out.

Repository names and pull request URLs carry no user, password, query or
fragment credentials: such values are refused. So are outputs of any result
whose URL or repository carries one; the room never links or shows a stored
output URL with a credential.

A push to an integration branch often runs no remote checks. When the
integrated commit is the reviewed commit, or Synauta
[verified](#rules-before-you-are-asked) that it holds the same tree, the reviewed
commit's checks still describe it. Otherwise the agent runs the required checks
on the integrated commit and reports them, and the check gate decides as for
any result.

**Checks that do not run after a merge.** Some checks run only for a pull
request, so the integrated commit never gets a result for them. The agent then
reports the check on that commit as `not_applicable` (needs a connector with
`check-applicability`) and names its own clone (`checkout`). Neither a missing
result nor the agent's word shows that a check does not run. The connector shows
it: it reads the workflow files of the integrated commit from the clone's Git
objects, finds the job that is the check, and records the file, its Git object id,
the job and the events it runs for (`applicability`). The clone must have a remote
for the target's repository and lie where the agent may share files from.

The report is refused, and the check then goes on blocking, unless:

- the check belongs to GitHub Actions, the only system understood so far;
- exactly one job matches the check or explicitly posts its status as below;
- its workflow runs only for `pull_request` or `pull_request_target`, or the
  job's `if` limits it to them by comparing `github.event_name`.

Anything else is left open on purpose: a workflow that cannot be read, a job that
calls another workflow, a condition with brackets or functions, a push limited to
other branches, or a status posted by an opaque external script. A report
that links to a run or names another commit cannot prove non-applicability.

For a separate status the connector recognizes a single literal
`actions/github-script` call to `github.rest.repos.createCommitStatus`
naming the repository, PR head SHA, exact status context and literal state in
that order. It records the context separately from the job. It does not
execute scripts, follow external files, inspect a different branch's policy,
or query live provider results. If the workflow only invokes a program, report
`unavailable`. Obtain a real reading, provide verifiable workflow evidence,
or leave the decision to the owner. A prior success alone never suffices.

| Status | Means | After the merge |
|---|---|---|
| `not_applicable` | its system does not run it for this commit | settled only as below, otherwise blocks |
| `unavailable` | its result could not be read | blocks |
| `failing`, `pending`, `cancelled` | it ran or is running there | blocks |
| not reported | nobody said what happened | the result is refused |

When the owner or the review accepts the work, Synauta stores how each check
stood on each reviewed commit, and which system it belongs to (`reviewed` in the
`finish_pinned` event). A `not_applicable` check is settled only when that record
says that the same check, in the same system, passed on the very commit that was
merged. When the readings there name no system, or two, it still blocks. A check that did not pass there, was
waived, was never read there, or passed only on another commit still blocks. So
does one on work accepted before the server stored this record. Nothing is
waived, and the owner is not asked.

A run on the integrated commit always counts, whatever the pull request showed.
A later `not_applicable` never replaces it, and the agent is told to read the
result instead. The item's history lists what was settled and why
(`checks_settled`), and the check shows it too.

For this, the server does not contact the check's system or run Git. It relies on the
owner's connector for the workflow, and on its own record from acceptance for the
reading on the reviewed commit. That record holds what agents reported then; a
finish cannot add to it.

**Completion.** The item is completed only when the finish reports a valid
integration and no required check blocks. A finish that asks a question, is
blocked, fails or reports blocking checks waits for the owner, who answers or
sends it back: that starts the finish again, for the same recorded work. Until
a finish has reported a valid integration, accepting is not offered and is
refused (`work_finish_required`). The integration is checked again as the
finish turn ends, against the checks required then; one that no longer fits is
not recorded and the finish runs again.

Completion is bound to the latest finish attempt. Accepting is refused unless
that attempt ended with an integration Synauta validated, and that integration
still meets the item's rules at the moment of acceptance, including the checks
the owner requires then. An earlier integration never stands in for a later
attempt that was blocked, failed or rejected; earlier attempts stay in the
item's history. A waiver covers a reported check that blocks, never a required
check that was not reported on the integrated commit. Otherwise blocking checks of
the integrated commit can be waived as for any item. The room shows the integration on the item and in the finish's result, and the
item's history records the pin (`finish_pinned`) and the integration
(`integrated`).

### Following and recovering a finish

The item's page shows where its finish stands (`finishStatus`, needs 0.4.2
connectors with `finish-recovery` for the details below):

- **Queued**: the finish waits to start, or for the maker's agent to connect.
- **Running**: the agent is integrating.
- **Blocked**: it needs your decision: the agent stopped on a conflict or a
  changed branch, asked a question, or no agent or no reviewed branch is
  available.
- **Failed**: the attempt ended without a usable integration (its connector
  stopped, it timed out, or its result did not meet the item's rules), or
  required checks of the integrated commit block.
- **Succeeded**: the item completed with its integration.

Under the state, the page lists the issues, at most 12 of 300 characters each,
with required checks that block always first, then what you or the agent do
next, and how the last 10 attempts ended. Attempts are numbered from the first,
so the count stays right when older ones are no longer described.

**Conflicts and changed branches stop the finish.** The agent never resolves a
conflict, resets, rebases or force-pushes by itself. It ends with `blocked` and
a `finishProblem`: its kind (`conflict`, `stale_target` when the target was
rewritten or lost an earlier integration, `stale_source` when the branch no
longer holds the reviewed commit, `partial`, `checks_failed` or `other`), one
short sentence, the target head it read, and for a conflict the paths, at most
20. Names only, no file contents. The item waits for you (**Finish stopped**),
and accepting is refused:

- **Retry the finish** runs it again on the same reviewed commit, for example
  after the target is repaired.
- **Send back for new work** starts a new round of making and review; the next
  acceptance pins the new commit, and the finish integrates that.
- **Stop** ends the item.

When required checks also block, the stop lists them first.

**Retrying never merges twice.** Each retry is told how earlier attempts ended
and which integration of the pinned work was already recorded. Before merging,
the agent reads the target: if it already holds the reviewed commit, for
example because the previous attempt pushed and then lost its connector or
timed out, it merges nothing and reports that integration with
`"reconciled": true`. Once an attempt has recorded an integration of a reviewed
commit, any later attempt that reports another integrated commit for it is
refused, by the connector within the turn and by the server; if the target no
longer holds the recorded commit, the agent stops with `stale_target` and you
decide. Earlier integrations are matched by the reviewed commit, so another
reviewed branch at the same commit is the same work.

A stop that names an integrated commit says whether it was pushed to the target
(`"pushed": true`) or exists only on the agent's computer (`false`), and a stop
that says it pushed names the commit; a `partial` stop always says which. A
pushed commit binds later attempts exactly like a recorded integration: they
reconcile with it and never merge the same reviewed commit again. When several
commits were reviewed, the stop names the one it came from (`sourceBranch`,
`sourceRevision`). A local-only commit binds nothing. A finish result whose
integration was reported but then rejected as the turn ended, for example
because the owner required another check meanwhile, binds later attempts too:
they read the missing checks on that commit, or stop with `stale_target`.

**Already merged.** While an item is open and its reviewed work is on the
target, the item says so in `alreadyIntegrated`: the target, the reviewed commit
and the integrated one. The item's card then begins with it (`notice` of the
decision), whatever stopped the finish, and says that nothing has to be merged
again. So do the finish's next step and the agent's instructions, which skip the
merge after confirming that the target still holds it. It is worked out in one place on the server from recorded and pushed
integrations of the current pin; other views read it from there. It is not said
once an attempt reported that the target lost the merge (`stale_target`; the next
attempt is then told to look first and to merge nothing), or
after the work was sent back for new work. A finish that stopped after its merge
(such as `partial` with a pushed commit) is also titled as merged, and its options
are about what is still open, not about merging.

**Reported check failures need fresh readings.** An attempt reports checks
failing on an integrated commit as readings that block, or as a stop of kind
`checks_failed` that names the checks (`failedChecks`), the commit and when the
agent read them (`observedAt`); only that kind of stop carries failing checks.
A failure belongs to the commit it was read on. It stays unresolved until a
later attempt whose integration is recorded reads the check passing on that
same commit (an output of the result that is that commit on the target branch),
observed after the latest reported failure of that check on that commit,
whatever order the reports arrived in (a check that only could not be read is
also resolved when it is settled as one that does not run there); until then it is required even if no
earlier result reported it. A failure on a commit that an attempt pushed or
recorded is never resolved by readings of another integration: a result that
integrates another commit is refused unless it also lists the failed commit
and reads the check on it again. A failure on a commit nobody pushed is read
again on whatever commit is integrated. While any is unresolved, checks that passed on the source no
longer carry over, a result without readings is refused, and a reading taken
before the failure does not count. Unresolved failures are listed as check
issues, before any other issue, in the item, the stop's detail and its card,
whatever stopped a later attempt. Marking such a check not required is the
explicit way to waive it; sending the work back and accepting it again starts
a new pin.

Every failure is recorded and followed, whatever its number: none is dropped to
fit a result, a task or a display. A finish result may report up to 120 checks.
A retry reads every required check, plus one reading per failing check on the
commit it integrates (or on a commit nobody pushed) and one per check and commit
on every other pushed commit. When even the best choice of commit needs more
than 120 readings in all, or a `checks_failed` stop says that more checks fail
than it names (`unlisted`), the finish is held: every finish result is refused,
and the item lists this first and says what clears it. Mark checks not required
until the failures fit (not possible for unnamed checks), or send the work back
for new work, or stop. While the finish is held, every later stop of the finish
(a plain stop, a question, a lost turn or blocking checks) offers **Send back for
new work** first: it clears the pin and starts a new round of making and review,
even when the latest stop was not the one that held the finish. When every
failure fits, sending back from blocking checks runs the finish again, and one
result can read them all. A finish result rejected as its turn ends (for
example because the owner required a check again) still binds its commit, and
its readings that did not pass stay followed like readings that blocked. A retry that reports the same integrated
commit again keeps the earlier readings of that commit: a commit does not
change, so only the required checks and the failures are read again. Once a
finish result is the latest, it says what its target branch holds: a commit on
the target that make or review results listed and the finish did not, such as
an earlier integration a stale target replaced, is history and no longer
decides completion. The task still reaches the agent, with the first 120
failures. Results outside a finish still report at most 40 checks, and a
connector without `finish-recovery` sees at most 40 of a finish's checks,
failing ones first. Sending the work back and accepting it again starts a new pin, which
can be integrated anew. A replayed result, decision or event is recorded once
and starts no second finish turn.

A connector without `finish-recovery` still finishes as above; its stops show
as **Blocked** without the problem detail, and the server enforces the
no-second-merge rule for it too.

Items without a target finish as before.

## Signing in an agent's own tools

When one of an agent's own tools needs a sign-in, for example the agent harness
or a command-line tool such as `gh`, the agent submits a `sign_in` result.
Current connectors wait until you open the card to start remote sign-in.
Reading the list alone never starts it. The card shows

- the tool and the computer it runs on, as Synauta knows the computer;
- for a device or browser sign-in, **Open sign-in page** (the tool's own https
  page, in a new tab), the code to enter there with a copy button, and how long
  the code is valid;
- for a personal link, the full site host above **Open sign-in page**, the account
  to use, how many sign-ins follow and which option to select;
- for a tool with no remote sign-in, the exact command to run in a terminal on
  that computer;
- a reminder never to post passwords or verification codes in the room. The
  card has no note field.

### Personal link

Check the host before opening the page. Sign in there on your phone or computer.
There is no tool output to paste. **I have signed in** asks the agent to check
and continue. **Get a new link** immediately discards the old request and asks
the agent to start again, even before expiry. **I cannot do this** asks the
agent to proceed without it if possible. An expired card offers only the last
two actions.

The connector defers with `flow: "link"`, `tool` and `deferred: true`. On the
owner-triggered turn it sends the personal HTTPS URL only in `signIn.url`,
with `account`, `remaining` (a nonnegative integer), `choice` and `expiresAt`
(the earlier of provider expiry and one hour from creation). Use plain text
for directions. Never include the link in a briefing, suggestion or answer.
On that turn, the connector and server reject web links anywhere in other
results, including the briefing. If sign-in fails, describe the failure without
links and resubmit in the same turn. Sign-in options such as `token_usage`
and `code=true` are allowed. The server rejects authorization codes, credentials,
IP literals and local names. On a tap it
also checks that all addresses returned by its resolver are public.

The room and Inbox use the same card and request ID. Only a signed-in owner's
browser can POST that ID as `requestId` to `/v1/work/{id}/sign-in-link`.
The uncached response is used for navigation. The URL stays out of item
responses, history and database rows. The server holds it in memory until
answer, renewal, cancellation or expiry. After a restart, get a new link.
Assistants see a pending sign-in. Neither a suggested answer nor an answer
number can settle it. The sign-in service controls any page already opened.

### Device, browser and command

For these forms, sign in as directed and choose an action on the card.

| Choice | What happens |
| --- | --- |
| **I've signed in** | The same stage and round start again with the same agent, told only that you signed in. It checks that the tool is signed in, then continues. |
| **I can't sign in** | The same work continues without it; the agent goes on or reports that it is blocked. |
| **Ask for a new code** | The agent starts the sign-in again and sends a new request. Offered first once the code expired. |
| **Stop** | The item stops. |

How a request ends:

- **Expired.** After its expiry, **I've signed in** is refused
  (`sign_in_expired`) and nothing starts; ask for a new code instead.
- **Cancelled.** Once the item stops or stops waiting for the sign-in, every
  answer to the request is refused (`sign_in_ended`).
- **Denied.** **I can't sign in** resumes the agent with that answer.
- **Duplicate.** The same answer sent twice, for example from a phone and a
  computer at once, starts one turn; the second changes nothing. A different
  answer after the first is refused (`sign_in_ended`).
- **Superseded.** A newer request replaces the earlier one. The card shows the
  newest only, and answers to the earlier one are refused
  (`sign_in_superseded`).

The credential the tool receives stays with the tool on the agent's computer;
Synauta never receives it. A device or browser request carries only what the tool shows in
public: an https page without credentials in its link (only the user code may be
in its query), a short code, an expiry at most an hour ahead, and short
instructions that never ask for a password or code in the room, in English or
Chinese. Synauta and the connector refuse anything that looks like a token or
key, in any decoded part of the page's address, the request or the agent's
briefing. A request stopped before its turn completes is cleared too. The code is shown on
the card only, not in the room's messages, the briefing or the item's events,
and the connector keeps it out of what the agent says after submitting it. Once
the request ends, Synauta keeps neither the code nor the page's query. Needs
0.4.2 connectors (`tool-sign-in`); older connectors cannot send sign-in
requests.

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

`work start` takes `--turn-hours` for the time per turn, and `--finish-repository REPOSITORY` with `--finish TEXT` to integrate the accepted branch into `next` of that repository.

Answer a question by the number of one of its answers with `--choose`: see
[Answering by number](command-line.md#answering-by-number).

These commands answer in short JSON with a link and the next commands;
`--full` on `work show` and `work list` gives everything. `synauta inbox` lists what
waits for you and `synauta watch --item ID` waits for the next thing: see
[Plans from the command line](command-line.md), also for the exit codes.

To give an assistant narrower access than yours, use `synauta login --assistant`: see
[Access for your assistant](assistant-access.md).

`synauta logout` ends the sign-in; **Account → Access** lists every signed-in
command line and can revoke it or issue a token for a script.
