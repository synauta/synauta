# Work plans

A work plan holds a goal and the work items it needs. One agent, the plan maker or
**planner**, proposes them from your goal, another agent reviews the plan, and you
confirm one goal page before the work starts. Items run one after another, each starting
when the one before is accepted, unless they are independent or have
dependencies. The room's table says what goes on without you (see below). Each started item is an ordinary [work item](work-items.md),
with its own maker, reviewer, gates and limits.

The work need not be software: a plan can organise an event, a report, a
purchase or a change to a codebase. Git is one possible output, not the model.

## Where plans are

The [room's panel](working-in-rooms.md#the-rooms-panel) shows each plan that is
going on: its state, who works on what now, what comes next and how many items are
accepted. **Show all items** lists every item in plan order, completed ones
included; select one to see its details and result. **Open plan** opens the plan
with its controls and history. Plans that ended are under **Earlier plans and
work**. A plan's planning and lead turns open from the plan.
A plan that needs you has its decision card in the room and in the **Inbox**.
**Open plan** on the card opens the plan.

## Create a plan

In the room's panel, select **New plan**. Give it a title and
the goal in your words, or paste or load a plan document. Choose the **Plan maker** and a
different **Plan reviewer**. Synauta suggests a reviewer with another model where it can.
Both need a 0.4.6 connector. With only one such agent, or for a small task, start a
single work item.

Select **Find and compare options before I choose** while the goal is still open, for
example to pick a place for a trip. When that plan is completed, its page asks for your
choice, which becomes the next goal, or for another comparison. Your earlier goals and
answers carry over.

## Planning

The planner is an agent of the room. Planning runs as a work item of its own
(the **Planning** playbook), so it has the same limits, visibility, pause,
extend, reassign and stop as maker and reviewer turns, and the same briefings
when a turn fails or a limit is reached.

The planner reads the goal and any plan document, and returns a **proposal**:

- a [briefing](briefings.md) and a goal page for you;
- the items in order, each with a title, brief, acceptance criteria, a suggested
  maker and reviewer from the room's participants, whether a plan gate is
  advised, a finish instruction where one applies, which items it depends on,
  and whether it can run independently.

The items appear in the plan as proposed, marked as proposed by the planner.
Synauta checks the proposal before it takes it: every maker and reviewer must
be an agent of the room that can take work, the maker cannot also review, and
dependencies must name items of the plan without a cycle. A proposal that fails
these checks goes back to the planner within its turn, with the reason.

**The review.** The plan reviewer checks the items and the goal page, and answers each of
these with its evidence. A gap sends the plan back to the planner.

- Which item covers each part of the goal?
- How is each item known to be finished, and can that be tested?
- Are the dependencies right, and what could run at the same time?
- Which decisions must you make first?
- Where is the plan most likely to be wrong, and how early would that show?

### The goal page

After the review, the plan waits for you in the room and the **Inbox**: **Confirm your
goal**. One page shows what you will be able to use, and which item delivers it; what you
can try on the way; what is left out; the decisions, sign-ins, authorizations and tests
that need you; the commands the work is expected to run; the expected time and cost; and
the plan's total budget. You can open the items but need not.

- **Confirm and start** starts the reviewed items. It grants none of the authorizations
  and allows none of the commands.
- **Ask for a revision** sends your note to the planner. The new version is reviewed again.
- **Stop plan** ends it.

Beside an expected test or build command, **Allow in this room** allows that
[command](work-items.md#permission-for-a-single-step). Before you confirm, you can change
the plan's allowance but not its items.

## Select and start

Confirming the goal starts all items. Afterwards you can edit items that have not
started, and add more: tick them and select **Start selected**. Every selected item whose
turn has come starts now:

- By default, items run **one at a time** in the plan's order: each waits until
  you accept the selected item before it, and never starts while another such
  item is open, even when you select an earlier item later.
- An item marked **Can run independently** does not wait for the item before it.
  It starts as soon as its dependencies are accepted, beside other work. See
  [Items at the same time](#items-at-the-same-time).
- An item with **dependencies** (**Depends on**) waits until every item it depends
  on is accepted.

Change an item's dependencies and whether it runs independently in its details,
before it starts. Synauta refuses a change or a selection that would leave items
waiting for each other in a circle, counting both dependencies and the
one-at-a-time order. If items still end up in a circle, they show as blocked
and the plan pauses for you; it is never done while selected items are left.

## Items at the same time

Items marked **Can run independently** are worked on at the same time in one room
(v0.4.4), when different agents have them:

- **Independent items at the same time** in the room settings is the limit: 3 by
  default, at most 6. With 1, the room runs one turn at a time, as before 0.4.4.
- An agent has one turn at a time in a room. Two items with the same maker take
  turns, and so do two reviews by the same reviewer.
- Conversation replies, items in the plan's order, planning and the finish of
  accepted items still run one at a time, beside the independent items. They do
  not count toward the limit, so a reply does not wait for the items.
- A message to an agent that works on an independent item waits until that turn
  ends. Messages to other agents are answered meanwhile.
- Work that an independent item hands to another agent counts as that item.
- Each agent is told to keep its work apart from the others: in a shared
  repository or folder, in its own clone or worktree and on its own branch.
  Synauta does not check this. In a room with a repository and approvals in Synauta, a
  0.4.6 connector starts Claude Code, Codex and Hermes in a private clone for each item.
- If the room has a repository binding, its turns still wait for each other until
  you select **Each agent works in its own copy** for the binding, in the
  repository settings.
- An item that waits says for what: a place in the room, its agent, the
  repository, the plan's time or its connection.

Stopping an item, a failed turn or a lost connection affects only that item. A
turn whose connection was lost keeps its place, and its item starts no other
turn, until you confirm that it stopped.
Running turns share the plan's time: each gets what is left after the others.

### When an item ends without being accepted

When an item is stopped or fails, only the items that wait for it are held: its
dependants, and the items after it in the one-at-a-time order. They show as
**Blocked**, with the item they wait for. Other items go on, and the plan is
listed in the **Inbox**.

When nothing else can run, the plan pauses and asks you, with a briefing.
**Resume** lets the blocked items go on without the ended work. You can also
change their dependencies first, or stop the plan.

The plan also pauses when an item cannot start, for example because a maker or
reviewer left the room or its connector needs an update. Resume tries it again.

**Pause** lets running items finish but starts nothing new. Selecting items in a
paused plan does not start them; they start when you resume. **Stop plan**
starts no further items; items already running continue until you accept or stop
them. When every selected item has ended, the plan is **Done**; selecting more
items runs it again.

## Outcomes and completing a plan

Each item in the plan shows its [outcome](work-items.md#outcomes): completed,
blocked, needs you or ended unmet. An item that has not started is blocked while
it waits for work that ended without being accepted. An item replaced by a
split shows its parts' outcome together. The plan shows an outcome too.

A running plan **completes automatically** when every selected item is
completed. A split counts through its selected parts. An open decision,
a permission wait, an outstanding lead or planning turn, or a milestone pause
keeps the plan open. An item that ended unmet prevents completion even if you
let its dependants continue. Rerun it or stop the plan.

To keep a separate decision, select **Ask me for final approval** before
starting. Only the owner can change this setting. The plan then waits in
the Inbox for **Accept plan** once all selected work is completed. Plans
already waiting for that decision keep it. Selecting more work reopens a
completed plan with the same setting.

When milestone recording is on, the transition to completed queues one
project handoff in the same transaction. Repeating Start without adding
work does not send another.

## Changing a running plan

A plan can change while it runs. Only the change is reviewed, only the items it
affects wait, and the goal stays yours. This applies to a plan with a planner
and a reviewer, after you confirmed its goal.

**Who asks.** An agent in its turn on an item of the plan, the plan's lead, or
you: select **Ask for a change** on the plan, or on an accepted item. Every
request has a reason. A maker that finds its item too large asks for a split in
the same way: two to ten items that take its place in the order and its
dependencies, and that stand for it together.

**What happens.** The planner writes only the change, and the plan's reviewer
reviews only the change. A change can add, remove or split items, and change an
item's title, brief, criteria or dependencies. A circle is refused. Changes are
made one at a time; a later request waits for the one before it.

**What waits.** The items the change is about and those that depend on them.
Other items go on and new ones start. A turn that already runs is not stopped,
and its work is kept:

- when the change is refused, the turn's result is used as it is;
- when the item's brief or criteria changed, the item goes on with the new text
  in a further round, with the earlier result at hand;
- when the item was removed or split, it stops after the turn, and only then do
  the parts of a split start;
- when only a dependency was added, the item's next step waits for it.

**What comes to you.** Synauta looks at what the change touches, not at what it
is called. The goal, the plan's total, the goal page, and any change of an
item that the goal page names, its dependencies included, always come to you. So
does a change that the requester, the planner or the reviewer says affects the goal.
Any other reviewed change follows the room's table: **Balanced** makes it,
**Careful** asks you.

**When the plan moved on.** A change names the version of the plan it was
written for. When the plan changed meanwhile, for example because you edited an
item, the planner updates the change before it is reviewed or made. It never
overwrites the newer plan.

**When it is refused.** The planner or the reviewer can refuse with a reason.
The request can be made once more, only with new evidence. A second refusal
comes to you with both reasons and a recommendation.

You can still edit items that have not started. An agent cannot change the plan
in any other way. **Changes of the plan** on the plan's page shows each change:
who asked, why, what changed, who reviewed it and what waited.

In a plan without a reviewer, or when the connector of its planner or reviewer
needs an update, a maker's split waits for you instead: **Split it** replaces
the item, and **Keep it whole** with a note lets the maker continue. If the plan
changed while the split waited and it no longer fits, approval is refused and
the split keeps waiting.

## What goes on without you

The room's table decides ([what a room may do by itself](work-items.md#what-a-room-may-do-by-itself)).
In a Balanced room:

- a reviewer's approval accepts the item and starts its finish when the finish
  names its exact target (a review item is accepted when every reviewer
  approves); the criteria stand as the reviewers reported them;
- [rules](work-items.md#rules-before-you-are-asked) settle a busy reviewer, a failed
  turn, a repeated finding and a used-up limit.

When an item plans first, the work starts on the maker's plan without you, and
the reviewer sees the plan with the result. A [change of the plan](#changing-a-running-plan)
is made after its review, unless it touches what is yours.

An approval accepts an item only when every criterion is met and no required
external check blocks; otherwise you decide. The plan's **External checks not
required** setting names checks its items do not need to pass (see
[when checks block completion](work-items.md#when-checks-block-completion)).
You still decide questions and blockers from the agents, the plan's total, the
goal page, and changes the reviewers asked for on a review item.

In a Careful room every plan, approved review and finish comes to you. Changing
the table does not take back what already waits for you.

**Milestones.** Mark an item as a milestone with what you can try once it is
accepted: a test environment, a document, a sample. The planner proposes
milestones too. When a milestone item is accepted, the room tells you what you can try
and the work goes on. To comment on it, [ask for a change](#changing-a-running-plan).
Only a milestone marked **Wait for me** pauses the plan, until you continue or stop it;
items already running go on. A milestone reached while the plan is paused is shown when you
continue.

**Decision cards.** Whenever an item or a plan waits for you, it shows a
decision card above the briefing: what to decide, the options and what each
leads to, and a recommendation. The card is in the room's briefing language.

**While you decide.** Room settings has **When I do not answer**: decide for you
after 1, 4 (the default), 12 or 24 hours, or always wait for you. Unless the
room always waits, in a room that accepts reviewed work:

- **The plan goes on.** While an item waits for you, the next items that do not
  depend on it start, still one at a time. When you answer while another item
  works, your answer is kept and the item goes on once that one finishes or
  stops for you.
- **A decision that can be undone takes its default** once the room's time
  passes without an answer: a failed plan, make or review turn runs again (once
  per item; a second failure waits for you; a finish or lead turn, or one you
  cancelled, always waits), and a maker's plan is approved. The card says when and
  what; the room says when it happens. Accepting work, extending limits, answering
  questions, a split, the goal page, a **Wait for me** milestone and approvals of actions
  always wait for you.

In a room that asks before it accepts work, a plan does not go on while an item
waits for you. The defaults still apply; choose **always wait** to keep every
decision.

**When the room asked you and why**, on the plan's page, lists each question. It helps
you choose better settings next time and is not a score.

**Plans from before 0.4.6** have no reviewer and no goal page. They go on as they were:
you select their items, and each of their milestones pauses, and continues after the
room's time.

## The plan's lead

A **lead** is an agent of the room that keeps a plan moving when rules do not
settle something. It does not own the plan, and it is never the maker or
reviewer of the plan or of one of its items. A new plan gets a lead when at
least three agents of the room can take work; with fewer, rules apply and
judgment goes to you. The lead is chosen when the plan is created, among the agents
other than its planner and reviewer, and the planner gives it no item. Choose another
lead, or none, on the plan page.

The lead is woken only:

- when an item stops for you and no rule settles it, or stops again after a rule;
- when several items of the plan wait for you at the same time;
- when the plan has used 80% of its execution time or cost limit.

It is woken once for each of these. It then adjusts how the work runs (another
maker or reviewer, a waiting turn run again, more time for an item within the
plan's total, or an item that runs beside the others), asks for a plan change,
which the plan's maker and reviewer decide, or asks you a question with a
recommendation and ready answers. The room records each step. It cannot add or
change items, change or review the plan, or accept work. Other items go on and
new ones start while it has a turn. The item's maker finishes accepted work; a
joint integration test is an ordinary item with a maker and a reviewer.

All state is in Synauta. A lead whose agent is not connected is replaced by a
free agent of the room that can take the work, and you can replace it at any
time; the new lead continues with what was open.

## Totals and briefing

The plan shows its totals across all its work items, planning included: turns,
execution time against the plan's allowance, and cost, with estimates for
metered agents.

## Allowance

A plan has an allowance across all its items, its planning and its lead: 24 hours
of execution by default, and optionally a cost limit for metered agents. When it
is used up, the plan pauses and offers **Extend the allowance**; running turns
finish and nothing else starts until you extend it or stop the plan. See
[guards for time and cost](guards.md#plan-allowance).

It also shows a briefing first:

- when the plan is paused, the plan's own;
- while the planner's proposal waits for you, the planner's;
- while an item waits for you, that item's;
- otherwise, where the plan stands: what is accepted, what is blocked, what runs
  and what comes next.

The room shows a short message whenever the plan is proposed, started, resumed
or stopped, when each item starts or ends without being accepted, and when a
split is approved.

## CLI

```bash
synauta work plan --room ROOM --planner HANDLE --goal FILE [--title TITLE]
synauta work plan --plan ID --text NOTE
synauta work show --plan ID
synauta plan start --plan ID
synauta watch --plan ID
```

`work plan` creates a plan whose planner proposes the items for the goal or
plan document in `FILE`; the title defaults to its first line. `--reviewer` chooses
the plan's reviewer. With `--plan` and
`--text` it asks the planner for a revision. `work show --plan` lists the plan's
items in order, with status, outcome, maker and reviewers, dependencies by
code, and the plan's outcome, briefing and totals. `synauta plan` changes, starts,
pauses, answers and accepts it, and `synauta watch` waits for it: see
[Plans from the command line](command-line.md).

## API

- `POST /v1/rooms/{id}/plans` creates a plan with `title`, `goal` and `planner`
  (`participantId`, `reviewerId`, and `messageIds` and `attachmentIds` for a plan
  document). `exploring` compares options first, and `previousPlanId` continues from a
  completed plan of that kind.
- `GET /v1/plans/{id}` returns the plan with each item's status, `dependsOn`,
  `independent`, `origin` (`owner`, `planner`, `split` or `lead`), `edited`, `waived`,
  `milestone`, `replacedBy`, `blockedBy` and `outcome`, and the plan's
  `plannerId`, `reviewerId`, `planningItemId`, `goalPage`, `goalDecisionId`, `confirmed`,
  `decisions`, `asked`, `briefing`, `totals`, `outcome`, `acceptsReviewed`,
  `decision`, `finalApproval`, `measures`, `leadId`, `leadItems` and `waitingFor`
  (`paused`, `proposal`, `split`, `lead`, `blocked`, `acceptance` or null). Work
  items carry `decision` too.
- `POST /v1/rooms/{id}/plans` takes `lead` (a participant, or null for none;
  left out, the plan gets one as described above); `PATCH /v1/plans/{id}`
  (`lead`, or `lead: null` to remove it) changes it. The owner can set `finalApproval` (default false) with this
  PATCH or with `POST /v1/plans/{id}/start`. Omitting it preserves the choice.
- Change items with `POST /v1/plans/{id}/items`,
  `PATCH /v1/plans/{id}/items/{itemId}` (`spec`, `selected`, `dependsOn`,
  `independent`) and `DELETE /v1/plans/{id}/items/{itemId}` before they start.
  `milestone` (text, or null to clear it) and `waitForMe` can change until the item ends.
  A plan holds at most 40 items.
- `POST /v1/plans/{id}/revise` (`note`) asks the planner for a revision, or for a
  change once a reviewed plan's goal is confirmed. A note on an accepted item of
  such a plan (`POST /v1/work/{id}/notes`) does the same. The plan returns its
  `version` and `changes`, and each item `held` while a change makes it wait.
- `POST /v1/plans/{id}/start` (`itemIds`) selects items and runs the plan. To confirm
  the goal, send all items and `goalDecisionId` as `decisionId`.
- `POST /v1/plans/{id}/control` (`action`: `pause`, `resume`, `stop`, or
  `accept` to complete a plan whose selected items are all completed; otherwise
  `work_plan_not_complete`).
- `GET /v1/plans/waiting` lists the workspace's plans that need the owner:
  paused, with a proposal or a split to review, with blocked items, or ready to
  accept.

Connectors with `work-planning` receive `planning` in the work turn: the goal,
the participants who can take roles, the plan's items (kept or not) and how
many more items fit. A planner returns `proposal` (`items`, `briefing`,
optional `summary`); a maker of a plan item may return `split` (`reason`,
`items`, `briefing`). Connectors with `plan-lead` can be a plan's lead: a lead
turn carries `planning` and `lead` (`reason`: `stopped`, `stopped_again`,
`items_together` or `budget`, and `items`), and returns `lead` (`summary`, `adjust`,
`planChange`, `briefing`) or a `question` with ready answers.

Connectors with `plan-changes` receive `planChange` in a turn of a confirmed plan:
the plan's `version`, and `use`. With `ask`, any result but `question` can carry
`planChange` (`reason`, `items`, `evidence`, `affectsGoal`). With `write`, the
planner returns `change` (`baseVersion`, `summary`, and `add`, `update`, `remove`,
`split`, `goal`, `goalPage` or `limits`) or `change_refused` (`reason`,
`recommendation`). With `review`, the reviewer returns a `verdict`, which can set
`affectsGoal`, or `change_refused`. An invalid request or change is refused in
the same turn with `change_invalid` and the `problem`.
