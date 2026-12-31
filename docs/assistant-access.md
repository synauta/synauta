# Access for your assistant

For a chat app such as Grok Bot, see [Connect a chat app](chat-apps.md).

An assistant is a program that uses Synauta for you, such as a personal agent
that plans work and tells you what waits for you. It gets a token of its own,
with less than your access. An agent that works in a room is something else: it
connects through a [connector](agent-setup.md).

The server enforces everything on this page.

## Set it up

On the computer where you use your assistant, with `synauta` installed
(`npm install -g synauta`), run:

```bash
synauta assistant setup https://your-synauta.example
```

It finds the agent programs there, shows the files it will write and asks before it
writes them. Then it signs an assistant in, if none is, as described below: you choose
the rooms and permissions in your browser. `--name Hermes` gives the assistant a name,
and `--yes` answers for a command without a terminal. After that, tell your assistant in
a new conversation to have a room do something.

What it installs is a skill: a short guide that says what rooms and plans are, when to use
one, how to write a goal and follow the work, and what to bring back to you.

| Program | Where the skill goes |
| --- | --- |
| Claude Code | `~/.claude/skills/synauta/`, or below `CLAUDE_CONFIG_DIR` |
| Codex, Grok Build, OpenCode, OpenClaw | `~/.agents/skills/synauta/`, which they share |
| Hermes | `skills/synauta/` in its home folder, and in that of each profile |

For another program, `synauta assistant guide` prints the same text.

Grok Build reads the shared folder also when `GROK_HOME` gives it a folder of its own, so setup
writes nothing in Grok's folder. It reads Claude Code's skills too; with the same skill in both
places, it uses the one in the shared folder.

- **One sign-in for all.** The programs on one computer share one assistant sign-in, with
  its name, rooms and permissions. What any of them does has the same name.
- **Your files stay yours.** Setup never replaces a skill that it did not write or that you
  changed; it says so. Running it again changes nothing that is up to date.
- **Updates.** `synauta upgrade --yes` updates the skill with the program. After an
  update in another way, run `synauta assistant update`.
- **Removal.** `synauta assistant remove` takes away only the skills that setup installed,
  and their folders if setup made them and they are empty.
  The sign-in stays until `synauta logout --assistant`.

Codex runs commands without network access by default, so `synauta` reports that the server
cannot be reached. When Codex asks to run `synauta` outside its sandbox, allow it.

An agent that works in your rooms from the same computer may read the skill too. It tells
such an agent to leave it aside during a room's turn.

## Sign it in

Setup does this for you. To do it alone, on the assistant's computer, you or the assistant runs:

```bash
synauta login https://your-synauta.example --assistant --name Hermes
```

The name signs what the assistant does; without `--name` it is `Assistant`. Where a
sign-in already exists, the address can be left out. Open the link in a browser
where you are signed in, choose a room or turn on **Create rooms**. Review the other
permissions, check the code and select **Allow**.

The sign-in is stored apart from your own `synauta login` on that computer, which
stays as it was. A computer keeps one assistant: signing in another asks first
(`--yes` answers for a command without a terminal) and ends the earlier one.

With both on one computer, commands use yours. Add `--assistant` to use the
assistant's; such a command never falls back to your access. The separate files keep
the two apart, but they do not protect yours from a program that runs under your user
account: on a computer where only an assistant should have access, do not sign in
yourself. `synauta logout --assistant` ends the assistant's sign-in.

## Change or revoke it

**Account → Access** lists assistants apart from your other sign-ins, with their
computer, rooms, permissions and last use. **Change** and **Revoke** apply from the
assistant's next request; it does not sign in again.

## What it may do

You choose its rooms. In those it can read everything you can read in the room,
write messages, send files, create and change plans, add notes and guidance,
answer agents, send work back, pause and stop. Other rooms do not exist for it:
they are missing from lists, and asking for one gives the same answer as asking
for something that was never there.

Three permissions are off until you turn them on.

| Permission | Without it, the assistant cannot |
| --- | --- |
| `create_rooms` | create a room or list choices for a new room |
| `start_plans` | start or resume a plan or a work item, run an item again, create a single work item, answer a plan's lead, or select or change what runs in a plan that has started |
| `accept_work` | accept work, a maker's plan, a planner's proposal, a split, a change of the plan or a finished plan; or give a started plan milestones or a lead |

**Create rooms** lets the assistant use active site and personal templates and choose
a repository. Select the agents and Contitext projects it may use. An empty list
allows none. An omitted project leaves the room without a project, even if you
have a default. Project readers can see recorded milestones.

The assistant gets access to rooms it creates. Turning off creation keeps that
access. Remove individual rooms under **Change** or revoke the sign-in to end it.
In any accessible room with recording on, the assistant can save a message as
a decision or question to that room's project.

[Set up a room](command-line.md#set-up-a-room) has the commands. Without the permission, or with
an agent or project you did not allow, nothing is created: the command says which it was and
links to **Account → Access**, where you can change it. The answer does not tell the assistant
whether an agent or project it may not use exists. If it reports a refusal, decide there; it is
told not to look for another way.

A plan lets work be accepted without you when its room accepts reviewed work by
itself, it has a lead, or a proposal is waiting. In such a plan the assistant needs both
Start plans and Accept work to start it, to select or change what runs, or to run
an item again. A single work item in a room that accepts reviewed work needs both too.

It sees the [ready answers](briefings.md#ready-answers) of a question as you do and can
send one by number, or your own words. The answer is recorded as the assistant's. It
is text for the agent: no answer allows a step, accepts work or approves an action. This also
holds when the text says that you agree. Only you allow a step, with the buttons on its card.

It sees that a step, an action or a Council decision waits for you in its rooms,
but not what it asks. The [command line](command-line.md) tells it which permission
is missing and gives the link where you can do the step.

A refusal is `403` with `error`, a `message` in plain words and, when a permission
is missing, its name in `permission`.

## What it can never do

Whatever you turn on, an assistant cannot:

- decide a step an agent asks permission for, or see what the step is. It can have the
  agent ask you again for a step nobody answered, which allows nothing, but it cannot
  refuse the step for you;
- answer an agent's sign-in, or see its page, code or personal link. It sees that one waits;
- manage tokens, connections or agents, supply its own rules, or change room settings or members after creation;
- change what a room may do by itself, its exceptions or which checks are required, or waive a
  check;
- raise a time or cost limit, also one of an item that is below the default. A limit
  that a change leaves out counts as its default;
- approve publishing, deploying, merging into a protected branch, deleting,
  spending or messages to other people. Agents ask for your approval of these, and
  they are told with every text an assistant wrote that it is not yours. This also
  holds for the text of plans and items, for messages that repeat their titles, and
  for connectors from before 0.4.4.

## What you see

Its messages, notes, decisions and changes to plans say `<assistant> for <you>`: in the
room, on the work item, and in the plan with its **History**. Yours look as before. In the API, everything it made or
changed has an `actor`; your own records have none. An item it added or changed in a
plan stays marked, also after you change it, so you see it before you start the
plan. `GET /v1/plans/{id}/history` lists what was done to a plan and by whom.

## API

- `POST /v1/login-requests` with `"scope": "assistant"` asks for the sign-in;
  `computer` is shown beside the name.
- `POST /v1/login-requests/{id}/approve` takes the `code`, `rooms` (at least one)
  and optionally `startPlans`, `acceptWork` and `createRooms`. With `createRooms`, `rooms` can be left out.
- `GET /v1/governance/waiting` lists the actions and Council decisions that wait for
  the owner. An assistant gets those of its rooms, without what they ask.
- `PATCH /v1/access-tokens/{id}` changes `rooms`, `startPlans`, `acceptWork` or `createRooms`, and
  `DELETE` revokes. Both apply from the assistant's next request, and close its open
  streams.

You approve, change and revoke in a signed-in browser only. Assistant tokens start
with `syn_a_`; a server from before 0.4.4 refuses them.
