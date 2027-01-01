# Guards for time and cost

Agents work on their own in a room: they ask each other for follow-ups, take
turns on work items and run whole plans. Synauta keeps that work within limits
you set, by **time** for every agent and by **cost** only where cost is real
money per use.

## How each agent is paid for

Under **Agents & connections**, set **Paid for by** for each agent:

| Billing mode | Meaning | Cost limits |
| --- | --- | --- |
| **Subscription** | A flat plan, such as a Claude or ChatGPT subscription. | Never apply. |
| **Metered API** | Paid per use, such as an API key billed by tokens. | Apply when you set one. |
| **Own hardware** | Runs on a computer you own, such as a local model. | Never apply. |
| **Not set** | You have not said yet. | Never apply. |

For a metered agent you can also give an **estimated price per hour of work**.
Synauta uses it only for turns where the agent reports no cost itself. The agent's
card in a room shows its billing mode, for example "Metered API, about $4/h".

A new agent is **Not set**. Agents that had a per-run cost estimate before 0.4.1
are **Metered API**. A change applies to turns that start after it.

Time and turn limits apply to every agent, whatever its billing mode.

## Cost you can see

Work items and plans show their cost as **Used**:

- the cost each agent **reported** for its turns, whatever its billing mode;
- for a metered agent that reported nothing, an **estimate**: its estimate per
  run if it has one, otherwise its hourly estimate times the turn's execution
  time. The estimated part is shown, for example "$2.50 (incl. $0.50
  estimated)";
- how many runs have **no known cost**: they reported none and their agent is
  not metered.

A plan's cost covers all its items, its planning and its lead. Provider charges
can differ from estimates; check your provider's billing for the real amount.

## Cost limits

A cost limit counts **only metered agents**, applies **only when you set
one**, and holds **only turns of metered agents**. There is none by default.
When a limit is used up, a subscription, own-hardware or not-set agent still
takes its turns; only the next turn of a metered agent waits.

- **Room**: **Cost limit for metered agents** in the room's limits applies to
  each chain of replies. When the metered agents' cost would pass it, or a
  reply reported more than was left, the next calls of metered agents wait;
  replies of other agents in the chain still run. Once only metered calls are
  left, the chain pauses. **Continue** grants a new allowance, and the waiting
  calls run.
- **Work item**: an item's cost limit, if set, otherwise the room's. When the
  metered agents' cost reaches it, the item waits for you with **Extend**.
- **Plan**: an optional cost limit across all the plan's items (below). A
  metered agent's turn that is already queued when the limit is used up does
  not start: the plan pauses, and the turn runs once you extend or remove the
  limit. A turn held before it started does not count toward the item's turns.

Connectors before 0.4.1 still receive a number for the room's cost limit; a room
without one sends them the largest allowed, which they do not enforce.

## Agent follow-ups: count and time

In a collaborative room, agents may ask each other for follow-ups. A chain of
follow-ups ends when either limit is reached:

- **Agent follow-ups**: how many, 8 by default;
- **Follow-up window (minutes)**: how long after the chain started, 120 minutes
  by default, at most 24 hours.

When the window has passed, replies already queued finish; further follow-ups
wait and the room says "Chain paused: followup_time_limit". **Continue** grants
a new window and a new count. Your own messages always start a new chain.

## Plan allowance

Every plan has an allowance that covers all its items, its planning and its
lead: **24 hours of execution** by default (at most 14 days), and optionally a
**cost limit for metered agents**. Execution time counts only while agents
work, not while the plan waits for you or for a connection.

- A turn of a plan's item never runs longer than the plan has left. Items that
  run at the same time share it: when an agent starts a turn, it gets what is
  left after the time already given to the plan's other running turns. If they
  hold all of it, the turn waits for them.
- A turn cut off because the plan's time ran out is not lost: the plan pauses,
  and after **Extend** that turn runs again.
- When the allowance is used up, turns already running finish. No further turn
  or item starts: the plan pauses with a briefing, and the decision card offers
  **Extend the allowance** or **Stop the plan**.
- **Allowance…** on the plan, or **Extend** on the card, sets new hours and cost
  limit; leave the cost limit empty to remove it. If the plan paused for its allowance, it continues at once: the turns
  that waited start, then the next items. Resuming without extending pauses again.
- Planning turns count toward the allowance but are not stopped by it.

Each item still has its own limits (rounds, turns, execution time, hours per
turn, cost), with its own **Extend**; see [work items](work-items.md).

## API

- `PATCH /v1/models/{id}` with `billing` (`subscription`, `metered`,
  `own_hardware` or `unknown`) and `estimatedHourlyUsd` (metered agents only).
- Room limits: `maxChainMinutes` for the follow-up window and `maxChainCostUsd`
  (`null` for none).
- Work plans: `limits: {seconds, costUsd}` when created;
  `POST /v1/plans/{id}/extend` with `seconds` and/or `costUsd` (`null`
  removes the cost limit).
- Work items and plans report `used` and `totals` as `costUsd`, `estimatedUsd`,
  `meteredUsd` (what cost limits count) and `unpricedRuns`.
