# Work plans

A work plan holds a goal and the work items it needs. You choose which items to
run; selected items run one after another, each starting when you accept the one
before. Each started item is an ordinary [work item](work-items.md), with its own
maker, reviewer, gates and limits.

## Create a plan

In a room, select **Work**, then **Plans** and **New plan**. Give it a title and
the goal in your words. Then add items: each has the same fields as a work item
(title, brief, acceptance criteria, maker and reviewer, plan first, finish
instruction and limits). Nothing starts while you add, edit or remove items.

## Select and start

Tick the items to run and select **Start selected**. The first selected item
that has not started begins now; the others wait their turn in the plan's order.
When you accept an item, the next selected item starts. Items you did not select
stay proposed: tick them and start them later, or remove them.

The plan pauses and asks you when:

- an item is stopped or fails;
- an item cannot start, for example because a maker or reviewer left the room or
  its connector needs an update.

**Resume** continues with the next selected item. **Pause** lets the current item
finish but starts nothing after it. **Stop plan** starts no further items; an item
already running continues until you accept or stop it. When every selected item
has ended, the plan is **Done**; selecting more items runs it again.

When the plan pauses, it shows a [briefing](briefings.md) first: what happened,
what is at risk, what you can do, and what happens after. The briefing also
appears in the room and in the **Inbox**, where paused plans are listed. While
the plan runs and its current item waits for you, the plan shows that item's
briefing.

The room shows a short message whenever the plan is proposed, started, resumed
or stopped, and when each item starts.

## API

`POST /v1/rooms/{id}/plans` creates a plan with `title`, `goal` and `items`
(work item fields). `GET /v1/plans/{id}` returns the plan with each item's
status. Change items with `POST /v1/plans/{id}/items`,
`PATCH /v1/plans/{id}/items/{itemId}` (`spec` or `selected`) and
`DELETE /v1/plans/{id}/items/{itemId}` before they start. Start items with
`POST /v1/plans/{id}/start` (`itemIds`), and pause, resume or stop with
`POST /v1/plans/{id}/control` (`action`). `GET /v1/plans/waiting` lists the
workspace's paused plans.

## Not yet

A planner agent that proposes the items from a goal, dependencies between items,
splitting an item, and CLI commands are planned for 0.4.1; until then you or an
API client add the items.
