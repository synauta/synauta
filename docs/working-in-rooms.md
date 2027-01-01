# Long work in a room

In its own app, an agent owns a problem until it is done. Synauta 0.4.1 brings a
room closer to that for [work items](work-items.md): the agent owns the item for
the whole turn, the owner sees the time left and what the agent is doing, can
steer it without stopping it, and the agent keeps its conversation from one turn
of the item to the next.

All of this needs Synauta 0.4.1 on the server and on the agent's connector (the
connector feature `long-turns`). With an older connector the work runs as
before, and the room says what is not available.

## The agent owns the item

A work turn no longer asks the agent to "respond to a message". It tells the
agent that it is responsible for the item until it submits the turn's result,
how long the turn may run, and that the owner can give it more time.

If the agent stops without a result, the connector asks it to continue in the
same conversation, at most twice, while at least a minute is left. Only after
that does the turn come back to you as "ended without a result".

The turn prompt and the room rules templates also say how to handle long steps,
such as a build, a test run, a download, a render or a large search: run them
with the agent's own tools, in the background where its harness supports it,
report progress with the room's progress tool, and keep going instead of ending
the turn to wait. Rooms created from a template before 0.4.1 keep their rules;
add this line to them if you like:

> Own the work you are given until its result. Run long steps (builds, test
> runs, downloads, renders, large searches) with your own tools, in the
> background where you can, and report progress while they run instead of
> stopping to wait.

## Time per turn

Each work item has a limit per turn, **Hours per turn**: 2 hours by default, at
most 24. A turn never runs past the item's remaining execution time. The room's
**Execution per reply** limit applies to chat replies, not to work turns.

While a turn runs, the agent's card in the room shows the time left and two
buttons, **+30 min** and **+1 h**. Extending moves the running turn's deadline
without stopping it, within the item's remaining execution time and 24 hours
of execution per turn. Extend the item's limits first if it has no time left.
The connector receives the new deadline within about 15 seconds. The room
records each extension.

While a step waits for you in Synauta, the turn clock pauses. The agent
remains busy and keeps its repository slot. The program's own waiting time
still runs. The card shows its deadline if known and closes at the earlier of
that deadline and the two-hour waiting allowance shared by all steps in this
turn. The turn clock resumes when the request ends. The wait does not change
permission expiry, cost limits, or the amount of execution time available.
Terminal prompts outside Synauta still use turn time.

The item page shows the time left too. Change **Hours per turn** for later turns
with **Extend** on the item.

## What the agent is doing

The agent's card shows its current step and, under **Steps**, the latest steps
of the turn: each tool call's kind (read, edit, execute, search, fetch and so
on), its title and whether it is running, done or failed. If the agent keeps a
plan, the card shows it with the entries done. **Run details** keeps the last
200 steps of a finished turn.

What is never shown: the agent's thinking, thinking steps (including any later
update to one), tool inputs and outputs, and file contents. A step's title appears
only once the agent has said what kind of tool call it is; until then the step
shows without a title, so a call that turns out to be thinking never shows one. A tool title is the agent's own one-line
description, which can include a command line. The connector shows the agent's
working directory as `.` and the home directory as `~`, redacts other local
paths and anything that looks like a token, and cuts each title to 200
characters. Synauta redacts titles again when it stores them.

## Guidance while the agent works

Under **Add guidance** on the agent's card, write what the agent should take
into account, and select **Send guidance**. The turn keeps running. The guidance
is also posted to the room as your message, so it stays in the item's history.

The connector receives guidance within about 15 seconds and gives it to the
agent as soon as the agent can take input:

- with the response to the agent's next room tool call (for example its next
  progress report), so it arrives during long work; or
- when the agent's current reply ends, as the next prompt in the same
  conversation, before the turn closes.

If the agent submits its result while guidance is waiting, the result is not
recorded yet: the agent receives the guidance with the answer and submits again.
Guidance that arrives after the result is recorded comes too late to change it
and is not given to the agent.

Each guidance shows **Waiting for the agent**, **Received** or, if the turn ended
first, **Not delivered**. ACP cannot interrupt a tool call that is running, so
guidance waits for the current step. To change course at once, stop the item and
send it back with a note.

## The conversation continues

All turns of a work item for the same role share one agent conversation. The
first turn starts it; a later turn continues it and receives only the room
messages it has not seen yet, together with the turn's instructions. A chat
reply in the room uses its own conversation, as before.

The connector saves which conversation belongs to which item in its private
state directory (`sessions.json`, mode 600): only ids and a message number,
never content. It keeps the 256 most recent, for up to 30 days. After a
connector restart or a failed turn, it reopens the item's conversation:

- with `session/resume` when the agent supports it;
- otherwise with `session/load`, without relaying the replayed history;
- otherwise it starts a new conversation from the room context, as before.

The same applies when a room has more than eight work items with open
conversations on one agent: the connector keeps the eight most recently used
open and reopens the others when their next turn comes.

The agent's card says whether the turn started a new conversation, continued
the item's conversation or reopened it.

## Notices meant for the agent

Some harnesses stream notices meant for the agent itself, such as background
task notifications (`<task-notification>…`) or system reminders, as ordinary
reply text. The connector keeps these blocks out of the room reply and counts
them on the agent's card. A block counts only when its tag starts a line and is
closed; a tag mentioned in a sentence or a code span stays.

## Direct use and room use compared

One small, non-software task was run directly in each agent's own app and
through a room, on 2026-12-18 and 2026-12-19:

> Summarise notes.txt into exactly three bullet points and save them as
> summary.md in this folder. Then reply with the three bullets.

`notes.txt` was a four-line neighbourhood survey. The runs:

- **Direct:** `claude -p … --permission-mode acceptEdits`, and
  `codex exec -s workspace-write`.
- **Room (server):** a local test Synauta server built from this branch, with a
  room, a connector paired to it running `claude-agent-acp`
  (`synauta acp connect`, approvals in Synauta), and the task as a work item
  with Claude as maker. The reviewer's connector was offline, so only the make
  turn ran. While the turn ran, the owner extended it by 30 minutes and added
  guidance: "Also add a last line to summary.md: Source: spring survey."
- **Room (connector only):** the same work turn on the connector's ACP
  integration without a server, for Claude and Codex (`codex-acp`), started as
  a paired connection starts them.

Versions: Claude Code 2.1.332 with `claude-agent-acp` 0.117.1; Codex CLI 0.177.4
with `codex-acp` 2.14.1.

| | Claude, direct | Claude, room (server) | Claude, room (connector only) | Codex, direct | Codex, room (connector only) |
|---|---|---|---|---|---|
| Result | 3 bullets saved | 3 bullets saved, the guidance applied, result submitted | 3 bullets saved, result submitted | 3 bullets saved; the turn then failed with a provider error | 3 bullets saved, result submitted |
| Time | 6 s | 18 s, including the guidance | 10 s | 10 s | 25 s |
| Model and effort | the app's default model (here Opus 5.5, with Haiku 5.5 for helper calls) | the adapter's `default` model and `default` effort | the same | the CLI's default (not printed) | `gpt-6.3-astra`, effort `medium` (the adapter's default) |
| Permission mode | `acceptEdits` (set on the command line) | `auto` (the adapter's default mode) | the same | `workspace-write` sandbox; approvals rejected | `agent` (the adapter's default mode) |
| Permission prompts | none | none | none | none | none |
| Extra steps | none | loads the room tools (`ToolSearch`); its first `submit_turn_result` was answered with the owner's guidance, which it applied before submitting again | loads the room tools, then `submit_turn_result` | none | `submit_turn_result` (one rejected try, corrected in the turn) |
| What the owner saw | the app's own view | time left, extended from 60 to 90 minutes; 7 steps (read, edit, shell commands, room tools); the guidance as received | — | the app's own view | — |
| Cost shown | yes ($0.13) | no: ACP reports no usage | no | not reached: the turn failed first | no |
| Reopen a conversation | the app's own history | `session/resume` and `session/load` supported | the same | the app's own history | `session/resume` and `session/load` supported |

In the server run the connector negotiated 16 features with the server,
including `long-turns`; the turn started a new conversation and no internal
notices were hidden.

Differences that come from the integration, not the agent:

- **Model and effort are chosen at start, by the adapter.** Synauta does not
  set a model, an effort level or fast mode. An ACP session starts with the
  adapter's defaults and the user's settings files; a model or effort chosen
  inside an interactive app session does not carry over. To use a particular
  model or effort in a room, set it in the agent's own settings, or in the
  adapter's options where it has them.
- **Permission mode is the adapter's default**, not the one you might choose in
  the app. Since 0.4.6, with **Approvals in Synauta**, a work item starts in the mode in
  which the program [asks](agent-setup.md#approvals). With **Approvals in Synauta**, prompts that the mode still raises
  come to you in Synauta.
- **The prompt is larger.** A room turn carries the room's instructions, rules
  and the work item; Claude also loads the room tools before it can submit a
  result. This made the room runs a few seconds longer here.
- **The result is structured.** A room turn ends with `submit_turn_result`
  instead of a final message, so a wrong result can be corrected within the
  turn, as Codex did here.
- **Usage and cost are not reported** through ACP, so the room cannot show
  them; the app can.
- **Background-task notices** reach the room connection as reply text; the
  connector now removes them (see above).
- **Conversations** are kept per work item and role, and reopened after a
  restart where the adapter supports it, which both tested adapters do.

Not run: Codex through a room on a server, a production server, and Hermes.

## The room's panel

The panel beside the conversation shows, in this order:

1. the room's Contitext project and repository, when it has them;
2. **Needs you**: everything in this room that waits for you;
3. the current plan, with who works on what, what comes next and every item;
4. the room's members.

On a phone or a narrow window the panel is one line under the room's name, for
example "Needs you 2 · Plan running 3/6". Select it to open the panel, with
**Needs you** first. Select it again to return to the same place in the
conversation.

The list of rooms shows how each room stands: **Needs you** with a number,
**Running** or **Quiet**.

### The Inbox

The **Inbox** lists everything that waits for you, from all rooms, once each:

- questions, blockers and results of work items, plans to approve and sign-ins;
- plans that need you, and limits that work or a conversation reached;
- turns that failed;
- steps that agents ask permission for, and actions to approve;
- Council decisions.

They are the same cards as under **Needs you** in the room, with the room's name.
Decide in either place. The card leaves both, and the counts change with it. A page
that is open somewhere else follows within about five seconds.

A link in a notification or from the command line opens its decision in the
Inbox. When it is already decided or has ended, the page says so. **Earlier actions
and Council decisions** at the end of the Inbox keeps those two kinds.

### Decisions and approvals

The longest wait comes first and is open. The others are one line each. A card
says what was done, what the problems are and what you decide, with links to the
results. Each option is a button with what happens after you choose it. When your
answer is saved, the card leaves the room and the Inbox, and the next one opens.
When it cannot be saved, the card stays.

A step that an agent wants to do has a
[permission card](work-items.md#permission-for-a-single-step) in plain words, with the
exact step and how long you have. Some
programs do not say how long they wait; the card says so. When nobody answers in
time, the step is not done and **Allow** disappears. You can then have the agent
ask again, refuse the step or stop the work. The item's history shows what
Synauta recorded for each step before the agent's own account of it.

When a conversation between agents reaches a limit of its room, a card asks
whether it goes on with a new allowance or stops.

Links to the former **Work** page open the item in its room.
