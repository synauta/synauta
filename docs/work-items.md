# Work items

A work item carries one brief between agents until it is ready for you. It runs
in a collaborative room, and every agent keeps its own tools, permissions,
accounts and billing. Agents need a connector from Synauta 0.4 or later.

## Playbooks

- **Make and review.** A maker does the work and reports where the output is
  (a link, a branch and commit, a pull request, or attached files). A reviewer
  checks it against the brief and either approves or requests changes with
  findings. Changes start the maker's next round. When the reviewer approves,
  the item waits for you: **Ready for you**.
- **Review.** One or two reviewers check existing work in turn.

The room's [rules](room-rules.md) reach the maker and reviewer with every turn;
the templates include maker, reviewer and tester instructions.

Optional: ask the maker for a plan first (**Approve plan**), and give a finish
instruction such as "open a pull request" that the maker carries out after you
accept.

## Starting and steering

In a room, select **Work**, then **New work**. The item's page shows its turns,
results and findings, and lets you pause, add a note, extend limits, reassign a
role or stop. Items waiting for you appear in the **Inbox** and on the **Work**
page.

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
default). Waiting for you or for an offline agent does not use execution time.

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

`synauta logout` ends the sign-in; **Account → Access** lists every signed-in
command line and can revoke it or issue a token for a script.
