# Work plans

A work plan holds a goal and the work items it needs. You add the items, or
choose an agent as the plan's **planner** to propose them from the goal. You
choose which items to run. Selected items run one after another, each starting
when the one before is accepted, unless you mark items as independent or give
them dependencies. The room's table says what goes on without you (see below). Each started item is an ordinary [work item](work-items.md),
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
the goal in your words, or paste or load a plan document. Then either:

- choose a **Planner**, and the planner proposes the items (see below); or
- leave the planner empty and add the items yourself. Each item has the same
  fields as a work item: title, brief, acceptance criteria, maker and reviewer,
  plan first, finish instruction and limits.

Nothing starts while you add, edit or remove items.

## Planning

The planner is an agent of the room. Planning runs as a work item of its own
(the **Planning** playbook), so it has the same limits, visibility, pause,
extend, reassign and stop as maker and reviewer turns, and the same briefings
when a turn fails or a limit is reached.

The planner reads the goal and any plan document, and returns a **proposal**:

- a [briefing](briefings.md) for you first: what the proposal covers, what it
  leaves out and what to decide;
- the items in order, each with a title, brief, acceptance criteria, a suggested
  maker and reviewer from the room's participants, whether a plan gate is
  advised, a finish instruction where one applies, which items it depends on,
  and whether it can run independently.

The items appear in the plan as proposed, marked as proposed by the planner.
Synauta checks the proposal before it takes it: every maker and reviewer must
be an agent of the room that can take work, the maker cannot also review, and
dependencies must name items of the plan without a cycle. A proposal that fails
these checks goes back to the planner within its turn, with the reason.

Then you edit, select and start items as usual. While the proposal waits for
you, the plan is in the **Inbox**.

- **Ask for a revision**: write a note and the planner proposes again. Items you
  added, edited, selected or started are kept; the planner's other proposed items
  are replaced. A new item with the same key as an old one takes its place, in
  the plan's order as well, so items that depended on the old one depend on the
  new one and still come after it. An old item that a
  kept or new item depends on, and that nothing replaces, stays.
- **End planning** on the planning work item when you no longer need the
  planner. You can still ask for a revision later; that starts a new planning
  work item.

A planner needs a 0.4.1 connector (`work-planning` feature). Synauta refuses a
planner whose connector is older.

## Select and start

Tick the items to run and select **Start selected**. Every selected item whose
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
  Synauta does not create copies and does not check this.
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
In a Balanced room, between milestones:

- a reviewer's approval accepts the item and starts its finish when the finish
  names its exact target (a review item is accepted when every reviewer
  approves); the criteria stand as the reviewers reported them;
- a finding the reviewer repeats goes back to the maker once, a failed turn runs
  again once, and an item that used its allowance is extended within the plan's
  total.

When an item plans first, the work starts on the maker's plan without you, and
the reviewer sees the plan with the result. A [change of the plan](#changing-a-running-plan)
is made after its review, unless it touches what is yours.

An approval accepts an item only when every criterion is met and no required
external check blocks; otherwise you decide. The plan's **External checks not
required** setting names checks its items do not need to pass (see
[when checks block completion](work-items.md#when-checks-block-completion)).
You still decide questions and blockers from the agents, the plan's total, the
planner's proposal, and changes the reviewers asked for on a review item.

In a Careful room every plan, approved review and finish comes to you. Changing
the table does not take back what already waits for you.

**Milestones.** Mark an item as a milestone with what you can try once it is
accepted: a test environment, a document, a sample. The planner proposes
milestones too. When a milestone item is accepted, the plan pauses for you;
items already running go on. Continue the plan, ask the planner for changes, or
stop it. A milestone reached while the plan is paused is shown when you
continue. Setting a milestone counts as your change, so a revision keeps the
item.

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
  cancelled, always waits), a maker's plan is approved, and the plan continues
  after a milestone. The card says when and what; the room says when it
  happens. Accepting work, extending limits, answering questions, a split, the
  planner's proposal and approvals of actions always wait for you.

In a room that asks before it accepts work, a plan does not go on while an item
waits for you. The defaults still apply; choose **always wait** to keep every
decision.

**Measures.** The plan shows how many decisions it asked of you (its own pauses
for you, other than the ones you made, and every stop of its items and planning
for you), how long it waited for you, and how long the agents worked.

## The plan's lead (experimental)

The lead is experimental and off unless you choose one. Without a lead, a plan
works as described above: the server reports where the plan stands, rules and
reviews settle what they can, and you decide what needs judgment. A lead takes
over part of that judgment and holds the plan while it works, so it puts one
agent back in the middle of the plan. See
[ADR-0020](adr/0020-room-decision-model.md) for why it is not the default.

A plan can have a **lead**: an agent of the room that owns the plan's result,
so you decide only at milestones and on what only you can decide. Choose it on
the plan page, under **Experimental: a lead for this plan**, with how it integrates accepted work, for example "merge each
accepted branch into release/next and run the tests" or "add each booking to
the shared calendar". The lead's connector must support leading (0.4.1 or
later).

- **After an item is accepted**, the lead takes a turn: it integrates the work
  as the plan says, reads the item's reviews, and adds new items for findings
  that still need work. They join the plan selected, after the items there.
  Items accepted while the lead works wait for its next turn. The next items
  start once the lead's turn ends, and a milestone waits for it too, so you try
  the integrated result.
- **When an item runs out of review rounds**, it goes to the lead first. The
  lead gives the maker guidance that settles the finding, and the item gets two
  more rounds; the next time it runs out, you decide. If the lead cannot settle
  it, you decide at once.
- **When only you can decide**, the lead asks: a question, two or three options
  and its recommendation. The plan pauses with a decision card; choose an
  option or answer in your own words, and the lead goes on with your answer.
  Resuming the plan instead continues without an answer.

The lead's turns are work items of their own, listed on the plan page. Their
time counts in the plan's measures. A lead turn that stops for you holds the
plan until you answer it. Work accepted before you chose the lead is not handed
to it. The lead is told not to publish, deploy to production, merge into a
protected branch, delete data or message other people unless your notes approve
it.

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
plan document in `FILE`; the title defaults to its first line. With `--plan` and
`--text` it asks the planner for a revision. `work show --plan` lists the plan's
items in order, with status, outcome, maker and reviewers, dependencies by
code, and the plan's outcome, briefing and totals. `synauta plan` changes, starts,
pauses, answers and accepts it, and `synauta watch` waits for it: see
[Plans from the command line](command-line.md).

## API

- `POST /v1/rooms/{id}/plans` creates a plan with `title`, `goal` and `items`
  (work item fields), or with `planner` (`participantId`, and `messageIds` and
  `attachmentIds` for a plan document) to have the planner propose the items.
- `GET /v1/plans/{id}` returns the plan with each item's status, `dependsOn`,
  `independent`, `origin` (`owner`, `planner`, `split` or `lead`), `edited`, `waived`,
  `milestone`, `replacedBy`, `blockedBy` and `outcome`, and the plan's
  `plannerId`, `planningItemId`, `briefing`, `totals`, `outcome`, `acceptsReviewed`,
  `decision`, `finalApproval`, `measures`, `leadId`, `integration`, `leadItems` and `waitingFor`
  (`paused`, `proposal`, `split`, `lead`, `blocked`, `acceptance` or null). Work
  items carry `decision` too.
- `POST /v1/rooms/{id}/plans` takes `lead` (`participantId`, `integration`);
  `PATCH /v1/plans/{id}` (`lead`, or `lead: null` to remove it)
  changes it. The owner can set `finalApproval` (default false) with this
  PATCH or with `POST /v1/plans/{id}/start`. Omitting it preserves the choice.
- `POST /v1/plans/{id}/answer` (`note`) answers the lead's question; without one,
  `work_plan_no_question`.
- Change items with `POST /v1/plans/{id}/items`,
  `PATCH /v1/plans/{id}/items/{itemId}` (`spec`, `selected`, `dependsOn`,
  `independent`) and `DELETE /v1/plans/{id}/items/{itemId}` before they start.
  `milestone` (text, or null to clear it) can change until the item ends.
  A plan holds at most 40 items.
- `POST /v1/plans/{id}/revise` (`note`) asks the planner for a revision, or for a
  change once a reviewed plan's goal is confirmed. A note on an accepted item of
  such a plan (`POST /v1/work/{id}/notes`) does the same. The plan returns its
  `version` and `changes`, and each item `held` while a change makes it wait.
- `POST /v1/plans/{id}/start` (`itemIds`) selects items and runs the plan.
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
turn carries `planning` and `lead` (`integration`, `reason`: `accepted`,
`out_of_rounds` or `owner_answered`, and `itemTitle`), and returns `lead`
(`summary`, `outputs`, `items`, `guidance`, `ask`, `briefing`).

Connectors with `plan-changes` receive `planChange` in a turn of a confirmed plan:
the plan's `version`, and `use`. With `ask`, any result but `question` can carry
`planChange` (`reason`, `items`, `evidence`, `affectsGoal`). With `write`, the
planner returns `change` (`baseVersion`, `summary`, and `add`, `update`, `remove`,
`split`, `goal`, `goalPage` or `limits`) or `change_refused` (`reason`,
`recommendation`). With `review`, the reviewer returns a `verdict`, which can set
`affectsGoal`, or `change_refused`. An invalid request or change is refused in
the same turn with `change_invalid` and the `problem`.
