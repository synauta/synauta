# Plans from the command line

The command line covers the whole loop of a plan: propose it from a goal, review and
change its items, start it, wait for it, answer it and accept the result. A person
can use it, and so can an assistant with [access of its own](assistant-access.md). `synauta assistant setup` teaches your
assistant to use it.

Sign in once with `synauta login https://your-synauta.example`. The server must be
0.4.4 or later, and 0.4.5 for [setting up a room](#set-up-a-room). `synauta rooms --help` lists every command with its options.

## Set up a room

```bash
# What a room can have.
synauta template list
synauta room options
synauta contitext project list

# Make it, look at it, change it.
synauta room create --title "Garden" --template "Software development" --agents "Maker,Reviewer" --mode collaborative
synauta room create --title "Report" --template general --project team/report --repository "Report" --agents "Maker,Reviewer" --mode collaborative
synauta room show --room Garden
synauta room set --room Garden --project team/garden
synauta participant add --room Garden --agent "Tester"
```

| Option | What it takes |
| --- | --- |
| `--template` | a template from `template list` |
| `--project` | `OWNER/NAME` from `contitext project list` |
| `--repository` | a repository from `room options` |
| `--agents` | up to 16 agents from `room options`, separated by commas |

Each takes a name or an id. If several have the name, the error lists them in `choices`
with their ids, and nothing is done. Use the id for a name with a comma. A project and a
repository are optional.

`OWNER/NAME` means only that project. It is never matched with the display name of another
one, so a project you may not use is refused and not replaced.

- `room create` makes the room with everything or not at all. Without `--project`, your own
  sign-in uses your default Contitext project if you have one; `--project none` uses none.
  Work items need `--mode collaborative`; without it the room is human-led.
- If the answer is lost, the command looks for the room and says whether it exists. Read that
  before you run it again: each run makes a room.
- `room show` prints the mode, template, project, repository and agents. `recording` says
  whether [milestones](contitext.md#what-the-room-records) go to the project.
- `room set` changes only what you name, and `none` takes it away. Another template replaces the
  room's rules, also when you edited them. Naming the template the room already has changes
  nothing and keeps your edits, and `--template none` keeps the text of the rules. The agents you
  name become the room's agents: others are turned off, not removed. If it stops part way, the
  error says what was changed.
- `participant add --agent` adds one agent, or turns it on again. Repeating it adds no second one.

`room set` and `participant add` are only for your own sign-in. An assistant with the permission
[**Create rooms**](assistant-access.md#what-it-may-do) chooses these when it creates a room.
It must name a template, sees only the agents and projects you allowed, and has no project
unless it names one.

### Save an entry to the project

```bash
synauta contitext save --room Garden --message 12 --kind decision
```

This is [**Save to project**](contitext.md#save-a-message-to-the-project) for message 12, as a
`decision` or a `question`. `--message` takes the number or the id of a message; `synauta rooms history` and `say`
show both. `result` is `saved`, or `already_saved` when the message was saved
before. A message is saved once, so after a lost answer run the same command again. The room
needs a project and **Record milestones** on.

## The loop

```bash
# One agent plans the goal in the file, and another reviews the plan.
synauta work plan --room "Clean-up day" --planner planner --goal goal.md
synauta watch --plan PLAN

# Read the goal page and the items. Ask for a revision if something is missing.
synauta work show --plan PLAN
synauta plan item --plan PLAN --item 1
synauta work plan --plan PLAN --text "Add a rain date."

# Confirm the goal and start, wait, and decide what comes up.
synauta plan start --plan PLAN
synauta watch --plan PLAN
synauta plan answer --plan PLAN --text "Saturday"
synauta work accept --item ITEM
synauta plan accept --plan PLAN
```

The room's table says what goes on without you; only you change it, in room
settings. See [what a room may do by itself](work-items.md#what-a-room-may-do-by-itself).

Use `work accept` only when the current decision lists it. The room, Inbox and
command line offer work acceptance after a maker submits this item for review,
even if a later turn is blocked. For review-only work the submission is a
reviewer's verdict. A note, attachment or another item's result cannot qualify.
The server checks again when you act. Approving an item plan, proposal, split or change of a plan
is a separate decision. A missed permission still needs its own response.

| Command | What it does |
| --- | --- |
| `plan item` | shows one item with its brief and criteria; `--full` never shortens it |
| `work plan` | makes a plan; `--reviewer` chooses its reviewer. With `--plan` and `--text`, asks for a revision or, once the goal is confirmed, for a change |
| `plan add`, `plan edit`, `plan remove` | change items that have not started, once the goal is confirmed |
| `plan start` | confirms the goal and starts every item; later, starts the items in `--items 1,2` |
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
Council decisions. A conversation that reached a limit of its room is on the page only.
Each entry has the question, a short briefing and `exits`: every
way out with the `command` for it. There are up to six on a page (`--page 2`), fewer when
their ready answers are long, and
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

An agent's sign-in has no numbered answers. An assistant sees only that it waits, with the
link to its card: never the page, code or personal link. When the sign-in is refreshed, it is
another wait, with another id.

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

`inbox`, `plan`, `watch`, `work`, `file` and the commands that [set up a room](#set-up-a-room) print one JSON answer of at most 24,000
characters. Long texts are shortened and say by how much. The text that a ready answer
sends (`sends`) is never shortened. Addresses are never cut:
outputs that do not fit are left out whole, `moreOutputs` counts them and `next` has
the command that lists all. `link` is the page in
Synauta, and `next` lists the commands that make sense now. In them, replace
words in capitals such as `TEXT`, `WHY`, `NAME` and `FILE`. For everything, uncut, use `work show --full`,
`work list --full`, `plan item --full` or `inbox show`.

Many of these commands have `--wait ID`. It names the wait you saw: if that was
decided or changed meanwhile, the command does nothing and ends with exit code 7. A
change of the blocking checks counts too, so accepting with `--waive-checks` waives
only the checks as you saw them.

Read the numbered exits for each action in `inbox`, including the full note
in `sends`. Use the number for that action and the wait id shown with it.

```sh
synauta work send-back --item ITEM --wait ID --choose 1
synauta work accept --item ITEM --wait ID --waive-checks --choose 1
```

Use `--text "Your note"` instead of `--choose 1` to change the note. The MCP
`work` tool takes `action: "send-back"`, `item`, `wait` and either `choose` or
`text`. Assistants can show the same waiver reasons. Only the owner can waive
checks, in the room, Inbox or CLI.

## Errors and exit codes

An error of these commands is JSON on stderr: `error` (a code), `message` (what to
do) and often `link` or `next`. When an assistant lacks a permission,
`permission` names it and `link` is where the owner can do the step. For `create_rooms`, `link`
opens **Access**, where the owner turns the permission on and chooses its agents and projects.
`choices` lists what a name could have meant.

| Code | Meaning |
| --- | --- |
| 0 | Done. For `watch`: something needs a person, or the work ended; see `result` |
| 1 | Another failure, for example a server older than 0.4.4 |
| 2 | The command or a value is wrong, or a name fits several choices |
| 3 | `watch` reached its time limit |
| 4 | Not signed in, or the sign-in ended |
| 5 | This sign-in may not do it: a missing permission, an agent or project it may not use, or only the owner can |
| 6 | Not found, or in a room this sign-in may not use |
| 7 | Not possible now, or changed meanwhile |
| 8 | The server could not be reached, had a problem or is busy; try again |

Other commands, such as `room list`, `room mode`, `participant list` and `say`, end with 1 on any error, and with 2 when a
run did not succeed.
