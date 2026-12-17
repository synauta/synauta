# Work plans

A work plan holds a goal and the work items it needs. You add the items, or
choose an agent as the plan's **planner** to propose them from the goal. You
choose which items to run. Selected items run one after another, each starting
when you accept the one before, unless you mark items as independent or give
them dependencies. Each started item is an ordinary [work item](work-items.md),
with its own maker, reviewer, gates and limits.

The work need not be software: a plan can organise an event, a report, a
purchase or a change to a codebase. Git is one possible output, not the model.

## Create a plan

In a room, select **Work**, then **Plans** and **New plan**. Give it a title and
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
  are replaced.
- **End planning** on the planning work item when you no longer need the
  planner. You can still ask for a revision later; that starts a new planning
  work item.

A planner needs a 0.4.1 connector (`work-planning` feature). Synauta refuses a
planner whose connector is older.

## Select and start

Tick the items to run and select **Start selected**. Every selected item whose
turn has come starts now:

- By default, items run **one at a time** in the plan's order: each waits until
  you accept the selected item before it.
- An item marked **Can run independently** does not wait for the item before it.
  It starts as soon as its dependencies are accepted, beside other work.
- An item with **dependencies** (**Depends on**) waits until every item it depends
  on is accepted.

Change an item's dependencies and whether it runs independently in its details,
before it starts. Synauta refuses a dependency that would make a cycle.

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

## Splitting an item

A maker that finds its plan item too large can propose a **split** instead of
doing the work: two to ten items that replace it, with the reason and a
briefing. The item then waits for you at its gate:

- **Approve split**: the new items take the original's place in the plan's order
  and inherit its dependencies; items that depended on the original now depend
  on all of the new items. The original item ends as stopped, marked as split,
  and holds nothing back. The new items are selected when the original was, so
  a running plan goes on with them.
- **Send back** with a note: the maker continues the original item.

Only a maker of an item that belongs to a plan can propose a split, through a
0.4.1 connector. Items outside plans never receive the option.

## Totals and briefing

The plan shows its totals across all its work items, planning included: turns,
execution time and cost.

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
```

`work plan` creates a plan whose planner proposes the items for the goal or
plan document in `FILE`; the title defaults to its first line. With `--plan` and
`--text` it asks the planner for a revision. `work show --plan` lists the plan's
items in order, with status, maker and reviewers, dependencies by position, and
the plan's briefing and totals. Select and start items in the web app or the
API.

## API

- `POST /v1/rooms/{id}/plans` creates a plan with `title`, `goal` and `items`
  (work item fields), or with `planner` (`participantId`, and `messageIds` and
  `attachmentIds` for a plan document) to have the planner propose the items.
- `GET /v1/plans/{id}` returns the plan with each item's status, `dependsOn`,
  `independent`, `origin` (`owner`, `planner` or `split`), `edited`, `waived`
  and `blockedBy`, and the plan's `plannerId`, `planningItemId`, `briefing` and
  `totals`.
- Change items with `POST /v1/plans/{id}/items`,
  `PATCH /v1/plans/{id}/items/{itemId}` (`spec`, `selected`, `dependsOn`,
  `independent`) and `DELETE /v1/plans/{id}/items/{itemId}` before they start.
  A plan holds at most 40 items.
- `POST /v1/plans/{id}/revise` (`note`) asks the planner for a revision.
- `POST /v1/plans/{id}/start` (`itemIds`) selects items and runs the plan.
- `POST /v1/plans/{id}/control` (`action`: `pause`, `resume`, `stop`).
- `GET /v1/plans/waiting` lists the workspace's plans that need the owner:
  paused, with a proposal to review, or with blocked items.

Connectors with `work-planning` receive `planning` in the work turn: the goal,
the participants who can take roles, the plan's items (kept or not) and how
many more items fit. A planner returns `proposal` (`items`, `briefing`,
optional `summary`); a maker of a plan item may return `split` (`reason`,
`items`, `briefing`).
