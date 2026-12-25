# Access for your assistant

An assistant is a program that uses Synauta for you, such as a personal agent
that plans work and tells you what waits for you. It gets a token of its own,
with less than your access. An agent that works in a room is something else: it
connects through a [connector](agent-setup.md).

The server enforces everything on this page. The approval page, the controls in
**Account → Access** and `synauta login --assistant` are not part of it yet; until
then an assistant is set up through the API below.

## What it may do

You choose its rooms. In those it can read everything you can read in the room,
write messages, send files, create and change plans, add notes and guidance,
answer agents, send work back, pause and stop. Other rooms do not exist for it:
they are missing from lists, and asking for one gives the same answer as asking
for something that was never there.

Two permissions are off until you turn them on:

| Permission | Without it, the assistant cannot |
| --- | --- |
| `start_plans` | start or resume a plan or a work item, run an item again, create a single work item, answer a plan's lead, or select or change what runs in a plan that has started |
| `accept_work` | accept work, a maker's plan, a planner's proposal, a split or a finished plan; or give a started plan milestones or a lead |

A plan that asks at milestones, has a lead, or has a proposal waiting lets work be
accepted without you. In such a plan the assistant needs both permissions to start
it, to select or change what runs, or to run an item again.

A refusal is `403` with `error`, a `message` in plain words and, when a permission
is missing, its name in `permission`.

## What it can never do

Whatever you turn on, an assistant cannot:

- decide a step an agent asks permission for, or see what the step is;
- answer an agent's sign-in, or see its code;
- manage tokens, connections, agents, members, room settings or rules;
- change standing approvals, delegation or which checks are required, or waive a
  check;
- raise a time or cost limit, also one of an item that is below the default. A limit
  that a change leaves out counts as its default;
- approve publishing, deploying, merging into a protected branch, deleting,
  spending or messages to other people. Agents ask for your approval of these, and
  they are told with every text an assistant wrote that it is not yours. This also
  holds for the text of plans and items, for messages that repeat their titles, and
  for connectors from before 0.4.4.

## What you see

Its messages are signed `<assistant> for Owner`. In the API, everything it made or
changed has an `actor`; your own records have none. An item it added or changed in a
plan stays marked, also after you change it, so you see it before you start the
plan. `GET /v1/plans/{id}/history` lists what was done to a plan and by whom.

## API

- `POST /v1/login-requests` with `"scope": "assistant"` asks for the sign-in.
- `POST /v1/login-requests/{id}/approve` takes the `code`, `rooms` (at least one)
  and optionally `startPlans` and `acceptWork`.
- `PATCH /v1/access-tokens/{id}` changes `rooms`, `startPlans` or `acceptWork`, and
  `DELETE` revokes. Both apply from the assistant's next request, and close its open
  streams.

You approve, change and revoke in a signed-in browser only. Assistant tokens start
with `syn_a_`; a server from before 0.4.4 refuses them.
