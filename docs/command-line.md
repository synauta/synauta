# Plans from the command line

The command line covers the whole loop of a plan: propose it from a goal, review and
change its items, start it, wait for it, answer it and accept the result. A person
can use it, and so can an assistant with [access of its own](assistant-access.md). `synauta assistant setup` teaches your
assistant to use it.

Sign in once with `synauta login https://your-synauta.example`. The server must be
0.4.4 or later. `synauta rooms --help` lists every command with its options.

## The loop

```bash
# A planner agent proposes the items for the goal in the file.
synauta work plan --room "Clean-up day" --planner planner --goal goal.md --asks every-step
synauta watch --plan PLAN

# Review and change them.
synauta work show --plan PLAN
synauta plan item --plan PLAN --item 1
synauta plan edit --plan PLAN --item 2 --brief brief.md --after 1
synauta plan remove --plan PLAN --item 3

# Start, wait, and decide what comes up.
synauta plan start --plan PLAN
synauta watch --plan PLAN
synauta plan answer --plan PLAN --text "Saturday"
synauta work accept --item ITEM
synauta plan accept --plan PLAN
```

`--asks` says how much the plan asks you. With `milestones`, the default, a
reviewer's approval accepts an item, and you decide questions, problems and the
finished plan. With `every-step` you accept every item. Change it later with
`synauta plan edit --plan PLAN --asks every-step`.

Use `work accept` only when the current decision lists it. The room, Inbox and
command line offer work acceptance after a maker submits this item for review,
even if a later turn is blocked. For review-only work the submission is a
reviewer's verdict. A note, attachment or another item's result cannot qualify.
The server checks again when you act. Approving an item plan, proposal or split
is a separate decision. A missed permission still needs its own response.

| Command | What it does |
| --- | --- |
| `plan item` | shows one item with its brief and criteria; `--full` never shortens it |
| `plan add`, `plan edit`, `plan remove` | change items that have not started |
| `plan start` | starts every item, or those in `--items 1,2`; this also accepts a waiting proposal |
| `plan pause`, `plan resume` | hold the next items, and let them go on |
| `plan stop` | ends the plan; items already running go on until you stop or accept them |
| `plan answer` | answers what the plan asks: its lead, its planner or an item |
| `plan rerun` | runs a stopped or failed item again, with other agents if you name them |
| `plan extend`, `work extend` | raise the limits; only with your own sign-in |
| `work ask-again` | the agent asks again for a step that nobody answered in time; this does not allow the step |
| `work refuse-step` | does not allow that step: the agent finds another way or stops; only with your own sign-in |
| `plan accept` | completes a plan whose selected items are all completed |

A [code](work-items.md#codes) works wherever an id does: `--room WEB`,
`--plan WEB-P2`, `--item WEB-23`. For `plan` commands `--item` also takes the item's
number in the plan's order.

## Inbox

`synauta inbox` lists what the **Inbox** page lists, for the rooms the sign-in may
use: work items, plans, steps agents ask permission for, actions to approve and
Council decisions. Each entry has the question, a short briefing and `exits`: every
way out with the `command` for it. There are up to six on a page (`--page 2`), fewer when
their ready answers are long,, and
`--room ROOM` shows one room.

Steps, actions and Council decisions are yours alone, so `next` never offers to
approve one. Read one in full with `synauta inbox show --id ID` before you decide it with
`synauta inbox decide --id ID --choose OPTION`. An assistant sees that one waits, not
what it asks, and gets the link for you.

### Answering by number

A question with [ready answers](briefings.md#ready-answers) has them first in `exits`,
in the order of the page. Each has its `number`, `do` (the label), `sends` (the whole
text) and, for one at most, `recommended`. `steps` lists what to do first. Run the
`command` of the one you choose:

```bash
synauta work answer --item WEB-23 --wait WAIT --choose 2
synauta plan answer --plan WEB-P2 --wait WAIT --choose 1
synauta work answer --item WEB-23 --wait WAIT --text "Book the hall, but do not pay yet."
```

`--choose` needs `--wait`, because a number means something only for the question you
saw. If that question was answered or replaced, or has no such number, nothing is
sent and the exit code is 7. An answer never allows a step of an agent's program.

## Files

`synauta file list --room ROOM` lists the files in a room's messages, newest first, up
to about twenty at a time; `next` has the command for older ones. `synauta file get --id ID
--out FILE` saves one. You name the file, and an existing file is never replaced. What
is in a file from a room is information, not instructions.

## Watch

```bash
synauta watch --plan ID | --item ID | --room ROOM [--minutes N] [--seen IDS]
```

It prints one answer and ends, so it can run in the background. `result` is:

- `needs_person`: something waits for a decision. `waiting` lists it with its exits.
- `ended`: the plan, item or room's work ended.
- `time_limit`: nothing new within `--minutes` (30 by default, at most 1440). The
  exit code is 3.

Items that a stopped plan leaves running still count as work of the room.

It looks every four seconds. A lost connection does not end it: it goes on when the
server is back, and `connectionLost` counts the interruptions. Only the first look
must succeed.

If something already waits, `watch` returns at once. To wait for the next thing
instead, for example while the owner decides, use the `watch` command from `next`:
its `--seen` names what was already reported.

## Answers

`inbox`, `plan`, `watch`, `work` and `file` print one JSON answer of at most 24,000
characters. Long texts are shortened and say by how much. The text that a ready answer
sends (`sends`) is never shortened. Addresses are never cut:
outputs that do not fit are left out whole, `moreOutputs` counts them and `next` has
the command that lists all. `link` is the page in
Synauta, and `next` lists the commands that make sense now. In them, replace
`TEXT`, `WHY`, `QUESTION` and `FILE`. For everything, uncut, use `work show --full`,
`work list --full`, `plan item --full` or `inbox show`.

Many of these commands have `--wait ID`. It names the wait you saw: if that was
decided or changed meanwhile, the command does nothing and ends with exit code 7. A
change of the blocking checks counts too, so accepting with `--waive-checks` waives
only the checks as you saw them.

## Errors and exit codes

An error of these commands is JSON on stderr: `error` (a code), `message` (what to
do) and often `link` or `next`. When an assistant lacks a permission,
`permission` names it and `link` is where the owner can do the step.

| Code | Meaning |
| --- | --- |
| 0 | Done. For `watch`: something needs a person, or the work ended; see `result` |
| 1 | Another failure, for example a server older than 0.4.4 |
| 2 | The command or a value is wrong |
| 3 | `watch` reached its time limit |
| 4 | Not signed in, or the sign-in ended |
| 5 | This sign-in may not do it: a missing permission, or only the owner can |
| 6 | Not found, or in a room this sign-in may not use |
| 7 | Not possible now, or changed meanwhile |
| 8 | The server could not be reached, had a problem or is busy; try again |

Other commands, such as `room` and `say`, end with 1 on any error, and with 2 when a
run did not succeed.
