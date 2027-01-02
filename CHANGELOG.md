# Changelog

## Unreleased

### Fixed

- Claude Code on a computer that was connected with an older version no longer asks the owner before it uses Synauta's own room tools. In 0.4.6 such an agent stopped at its first progress report until the owner answered.

## 0.4.6 — 2027-01-01

Back up the database before this upgrade: going back to 0.4.5 needs that backup.
Upgrade the server first, then the connectors. 0.4.x connectors keep working
with this server without a new approval. Entries marked *(0.4.6 connectors)*
need the new version on that computer.

- Room settings and the new room form have one table of what a room may do by
  itself: Automatic, Ask me or Not allowed for 12 kinds of action, with the
  levels Careful, Balanced and Hands-off. It replaces the delegation switches,
  standing approvals and a plan's **Ask me** setting. Each row says what Synauta
  can enforce. New rooms start at Balanced.
- An action that asks can be automatic for one exact target, and a release can
  be authorized in advance for one version and destination *(0.4.6 connectors)*.
- When an item plans first, the maker's plan follows the row for work in one's
  own branch or copy: at every level the work starts without you, and the
  reviewer sees the plan with the result. Where that row is **Ask me**, the plan
  waits for you or for the room's time, as before.
- A proposed split waits for you in every room, also where delegation approved
  it before.
- The upgrade allows nothing new. Rooms keep what was automatic where the table
  can say it exactly, and otherwise ask: approved reviews outside a plan that ran
  at milestones, a maker's plan outside such a plan, splits, and every automatic
  retry, extension and replacement of an agent. Choose a level in room settings to
  change this. See [Upgrade to 0.4.6](docs/upgrading.md#upgrade-to-046).
- Permission cards say in plain words, in English or Chinese, what the agent says, what
  Synauta found, what could go wrong and what refusing leads to. For a repository's test
  or build command, one answer can cover the work item or the room. **What you allowed**
  in room settings lists these answers, and you can withdraw them.
- Ordinary steps in an item's own copy run without a question and are in the item's
  history. Claude Code starts work items in its asking mode, without a change to its own
  settings *(0.4.6 connectors)*. Codex works in its own sandbox and Hermes asks only before
  file changes, so Synauta does not see most of their steps. Setup says what each program
  asks about.
- A plan has a maker and a different reviewer. You confirm one goal page before work
  starts, or compare options first. A plan without a planner is no longer offered
  *(0.4.6 connectors)*.
- A running plan changes through a small review. Only the affected items wait, and a change
  of the goal, the budget or what the goal page promises comes to you.
- A milestone no longer stops a new plan unless it is marked **Wait for me**.
- Rules settle a busy reviewer, a failed turn, a used-up limit, pending GitHub Actions
  checks and a merge with the same content. For the last two the server reads GitHub's
  public API, without credentials.
- A plan's lead is woken only when no rule settles a stop. It adjusts how the work runs,
  asks for a plan change or asks you. It replaces the experimental lead, which added items
  and merged work.
- Email and webhook notifications cover every decision that waits for you, with the
  recommendation and what happens without an answer.
- A room template can suggest an authorization level. It applies only after you confirm it.
- `--asks` is gone from `synauta work plan` and `synauta plan edit`. 0.4.5
  connectors keep working and use no standing approvals.

### Known limits

- Not tested: a real plan from its goal page to its result without help, a choice
  with changing wishes, and notifications and permission cards on a real phone.
- Codex works in its own sandbox and Hermes asks only before file changes.
  Synauta does not see most of their steps, including reads outside the item's copy.
- Files in the `.github` folder of an item's copy count as ordinary files, so an
  agent can change a workflow there without a question. Look at such changes before
  they are merged.
- Merges with the same content and pending checks are verified only for public
  GitHub repositories.

See the [acceptance record](docs/verification/v0.4.6-acceptance.md).

## 0.4.5 — 2026-12-30

Upgrade the server first, then the connectors. 0.4.x connectors keep working
with this server without a new approval. Entries marked *(0.4.5 CLI)* or
*(0.4.5 connectors)* need the new version on that computer, and so do Grok
Build and using Synauta's own room tools without a question. The database
changes add tables and columns and give existing rooms, plans and work items
their codes; no data is removed.

### Work items

- When a run with an unknown outcome blocks queued work, the room and Inbox
  show one hold per run. The owner can confirm the work stopped and release
  the hold with an editable reason. Retrying the failed turn explains the hold.

- On a phone, the **Status** column of the acceptance criteria no longer
  breaks its words into single letters.

- Choose an editable reason to send work back or waive the listed checks
  from the room or Inbox. The CLI and MCP show the same numbered choices.
  Only the owner can waive checks.

### Agents and assistants

- Claude Code and Grok Build no longer ask the owner before they use
  Synauta's own room tools, such as reporting progress or submitting a
  result. Commands, file changes and other tools still ask.
- Step approvals hide personal sign-in links and one-time codes, including
  requests from older connectors. The server also cleans up earlier sign-in
  approvals when it upgrades.
- Setup checks whether an agent can give advice while working by waiting for
  advice during a short test step. Fast replies no longer race the check.

- `synauta connect` recognises Grok Build, checks its sign-in and tests a
  reply. Grok Build can make and review work in a room and use the assistant
  skill. The older Cursor agent stays under **Custom**.
- Chat apps such as Grok Bot can use Synauta's MCP server. Sign in through
  the browser, choose rooms and permissions, and revoke access under
  **Account → Access**. Starting plans and accepting work are off by default.
  Only the owner can allow a program step.
- **Create rooms** is a separate permission, off by default. Choose the
  agents and Contitext projects the assistant can use. It can set the
  template, agents, repository and project when creating a room through the
  command line or MCP. Later edits require the owner. See
  [Rooms from the command line](docs/command-line.md).
- **Templates** stores site and personal templates with version history.
  Copy, edit, archive, import or export one, or save a room's rules as a
  template. Operators can change site templates without a release. Existing
  rooms keep their rules until you review and apply an update.

### Permission to do a step

- Setup and `acp check` show known permission timeouts and offer changes
  for your approval. Each request sends a notification without the step
  details. The card shows the program's deadline when known. Waiting pauses
  the turn clock for up to two hours.
- An unanswered request lapses when the program stops waiting. A late answer
  is refused. For a blocked turn choose **Ask me again**, **Do not allow** or
  **Stop**. If the agent also asked a question, it comes first.
- The next turn tells the agent whether the step went unanswered or was
  refused. Agents try permitted steps through their program even without a
  standing approval. Written consent cannot bypass a program prompt.
  Council approval tools are reserved for Council tasks.
- **Accept as it is** requires work submitted for review. The same rule
  applies on the server, in the room, in the Inbox and on the command line.

### Help, sign-in and checks

- **Ask this agent** gets an explanation while the item keeps waiting.
  **Ask an advisor** gets a separate opinion. Setup checks whether read-only
  advice can run alongside work. Otherwise the card shows who is busy and
  who is free. Move or withdraw a waiting question, or retry a failed one
  without retyping. Timeouts say whether the agent started.
- For tools that give a personal sign-in link, only the owner can open it.
  The card shows the host and account, with buttons to confirm, renew or
  decline. The link is removed on answer or expiry, within an hour at most.
- After a merge, the server checks stored evidence before counting a
  pull-request-only check as **not applicable**. It must have passed on the
  reviewed commit. A result on the merged commit takes precedence. History
  explains the decision and a remaining blocker says the merge is done.

### Fixes from testing

- After a crash or restart the connector recovers a stale process lock, even
  when the operating system has reused the process number. A running
  connector keeps exclusive use of its state directory.

- The Inbox and room share one refresh every five seconds while visible.
  Background tabs stop polling. A decision card says **Needs you** once.
- Reassigning a running role leaves its current turn alone. A retry or
  resumed continuation goes to the new assignee.
- Work results open the file delivered with the reply. A connector can
  correct an unknown attachment reference before the turn ends.
- After an owner decision, the first turn back on that item cannot add a
  second decision through a suggestion. See [what this covers](docs/contitext.md#what-the-room-records).

### One panel in the room

- The panel beside the conversation shows the project and repository, what needs you,
  the current plan and the members. The separate **Work** pages are gone, and links to
  them open the item in its room. On a phone the panel is one status line that you
  open, and closing it returns to the same place in the conversation. See
  [The room's panel](docs/working-in-rooms.md#the-rooms-panel).
- Decisions and approvals use the same card: what was done, the problems, what you
  decide, and each option once with what it leads to. The longest wait is first and
  open, and the next one opens after you answer.
- The list of rooms shows **Needs you**, **Running** or **Quiet** for each room.
- A work item's history shows what was recorded for every step that asked for
  permission: allowed, refused, not answered or stopped. An agent's claim that you
  refused a step that nobody answered stays, marked as its own words.

### One Inbox

- The **Inbox** lists every kind of waiting decision from all rooms once, with the
  same cards as each room. Its separate sections are gone. A decision made in one
  place leaves the other within about five seconds, without a reload.
- Notification and command-line links open the decision itself, and say when it is
  already decided or has ended.
- A conversation that reached a limit of its room waits as a card in both places,
  in place of the notice above the message box. See
  [The Inbox](docs/working-in-rooms.md#the-inbox).

### Answer with one click

- An agent's question or blocker comes with one to three ready answers. The card asks
  one question in one sentence, folds the explanation under **Details**, and shows the
  whole text each answer sends. One click sends it; you can edit it or write something
  else. What you have to do first stands above **Done** and **I cannot do this**.
- An answer is text for the agent. It never allows a step of its program.
- MCP and the command line offer the same numbered answers. On the command line use `--choose 2`. *(0.4.5 CLI)*
- Agents on older connectors need no answers. If one recommends something, the card
  offers **Continue as you recommend**. *(0.4.5 connectors)* See
  [Ready answers](docs/briefings.md#ready-answers).

### A room keeps its Contitext project up to date

- Synauta records owner decisions, one handoff when a plan or standalone
  item ends, and at most one daily checkpoint per room. Delivery retries
  in the background. Agents receive the latest handoff even without their
  own connection. Rooms use the full project name, including its owner.
- **Room settings → Contitext project → Record milestones** lets Synauta write a
  room's results and decisions to its project. The setting says what is sent and
  who can read it, and warns when the project is shared or belongs to somebody
  else. Rooms that already have a project ask you once; nothing is sent before.
- The top of the room's right panel shows the project with its last entry, or why
  there is none, and the room's repository. It replaces the strip under the header.
- With a Contitext account linked, creating a room asks for its project or **None**.
- **Save to project** on a message keeps it as a decision or a question. See
  [Contitext projects in rooms](docs/contitext.md).

### One code for each piece of work

- Rooms, plans and work items have fixed codes, such as `WEB`, `WEB-P2` and `WEB-23`.
  They stand before the title everywhere, and stay the same when an item is renamed,
  moved or run again. `WEB-23 Q2` is the second question of that item. Existing rooms get
  a suggested code; change it in **Room settings**. See
  [Codes](docs/work-items.md#codes).
- The room's agents, the advisor and your assistant learn the codes and the rule from
  Synauta. You do not have to tell them.
- The command line takes a code wherever it takes an id: `synauta work show --item WEB-23`.
  *(0.4.5 CLI)*
- `GET /v1/codes/{code}` tells what a code stands for.

### Shorter cards

- A card shows only the checks that need attention, each once. Passing checks are one
  sentence, and the full list with earlier results is folded.

### Known limits

- Agents still ask for each command and file change that their program does not
  allow by itself, and the card does not yet say in plain words what a command
  is for or what it risks.
- Continuing a room's work elsewhere from its Contitext project was tested again
  only with a stand-in after a failure with a real project was fixed. Long
  handoffs can be cut in the middle of a sentence.
- Asking again after a program stopped waiting was tested with simulated
  programs only.
- Grok Build does not say where a tool server comes from. Another server named
  exactly `synauta_room` cannot be told apart from Synauta's own.
- On a phone, result files and waived checks are hard to find, and a sign-in
  page opens in a new tab that you close yourself.
- 0.4.4 starts on the upgraded database, but without the features above. Let
  running turns finish before you go back.

See the [acceptance record](docs/verification/v0.4.5-acceptance.md).

## 0.4.4 — 2026-12-25

Upgrade the server first, then the connectors. 0.4.x connectors keep working
with this server without a new approval. Entries marked *(0.4.4 CLI)* or
*(0.4.4 connector)* need the new version on that computer. The database
changes add columns and two tables and replace a few indexes; no data is
removed. To go back to 0.4.3, see the last known limit.

### Your assistant can run rooms for you

- `synauta assistant setup` teaches the agent programs you already talk to, such
  as Claude Code, Codex, Hermes, OpenCode and OpenClaw, to use rooms for you. It
  shows what it will write, asks, installs a skill for each and signs an
  assistant in. `synauta upgrade` updates the skill, `synauta assistant remove`
  takes it away, and `synauta assistant guide` prints it for other programs.
  **Agents & connections** shows the command under **Let your assistant use
  Synauta**. *(0.4.4 CLI)*
- The assistant has narrower access than you: the rooms you choose, and separate
  permissions to start plans and to accept work, both off by default. It can
  never approve an agent's steps, change settings or limits, or give your
  approval to publish, deploy, delete or spend. What it does is recorded and
  shown as its own, for you. Change or revoke it under **Account → Access**. See
  [Access for your assistant](docs/assistant-access.md). *(0.4.4 CLI)*
- A plan has a **History** of what was done to it and by whom.

### Plans from the command line

- The command line covers the whole loop of a plan. `synauta inbox` lists what
  waits for you with the command for each way out, `synauta plan` changes,
  starts, pauses, answers and accepts a plan, and `synauta watch` returns when
  something needs a person or the work ends. See
  [Plans from the command line](docs/command-line.md). *(0.4.4 CLI)*
- `synauta file list` and `synauta file get` list and save the files of a room.
  *(0.4.4 CLI)*
- **Changed:** `synauta work` commands answer in short JSON with a link and the
  next commands, and their errors are JSON with an exit code for each kind.
  Scripts that read the earlier output of `work show --item ID` or `work list`
  need `--full`. *(0.4.4 CLI)*
- `synauta room …` and `synauta participant …` work as written. Before, they
  needed `synauta rooms` in front, although messages named the short form.
  *(0.4.4 CLI)*

### Several agents at the same time

- Independent items of a plan are worked on at the same time in one room, by
  different agents. **Independent items at the same time** in the room settings
  sets the limit: 3 by default, 1 for one at a time. Existing rooms get 3; it
  affects only items marked **Can run independently**. Conversation replies,
  ordered items and the finish of accepted items keep running one at a time.
- A repository binding can say that each agent works in its own copy, so several
  can use the repository at once. Off by default.

### Agents and connections

- Setup names a Hermes agent after its profile, for example `studio-hermes-dev`,
  instead of numbering it. The default profile stays `studio-hermes`. *(0.4.4
  connector)*
- The approval page and **Agents & connections** show an agent that is connected
  but did not reply to setup's check, with what to do about it. Before, only the
  terminal said so and the page showed **Connected**. *(0.4.4 connector)*
- Setup and `acp check --reply` name the agent in each result, so several agents
  of one program can be told apart. *(0.4.4 connector)*

### Fixes

- A live room stream opened with an access token stays open, and ends when the
  token is revoked. Before, it ended right after connecting.
- The live browser relay no longer closes a session when a burst fills its
  512 KiB limit exactly, and its control no longer refuses a new sign-in when the
  database's clock is slightly behind the server's. Operating an agent's browser
  live stays disabled.

### Known limits

- All agent programs on one computer share one assistant sign-in, with its name,
  rooms and permissions.
- Codex runs commands without network access by default. Allow `synauta` when it
  asks.
- 0.4.3 starts on the upgraded database, but it refuses assistant sign-ins and works
  on one turn per room. Let running turns finish before you go back.

## 0.4.3 — 2026-12-24

Upgrade the server first, then the connectors. 0.4.x connectors keep working
with this server without a new approval. The features marked *(0.4.3
connector)* start once a computer runs the new connector. The database changes
only add columns and one table.

### Ask before deciding

- **Ask advisor** on a decision card puts a question to one of your connected
  agents before you decide: on work items, plans, steps, action approvals and
  Council decisions, in the room and in the Inbox, on a computer or a phone.
  Synauta picks a planner or reviewer that did not write the proposal; you can
  choose another agent for the room or for one card. *(0.4.3 connector)*
- The advisor gets the decision with its briefing and history, in a session of
  its own. Synauta gives it no room tools, approvals or grants, and it cannot
  decide for you. The agent keeps its own tools and folder; Synauta adds no
  sandbox. See [ACP agents](docs/acp.md).
- The discussion stays with the decision, next to what you decided.

### One view of the work

- A decision is the same card in the room, on its plan or item, and in the
  Inbox. Deciding in one place settles it everywhere, and a card that is out of
  date refreshes instead of deciding something else. A plan no longer asks a
  second time about one of its items.
- The participants panel shows accepted progress, the next milestones and what
  each agent is doing, and opens the plan, item, running turn or decision
  directly. New announcements in the conversation link to the work they are
  about.
- Back, Forward, reload and shared links return to the same plan, item or
  decision.
- On a phone, an open decision scrolls with the room instead of inside its own
  box, and the composer reads **Message the room**.

### Fewer interruptions

- **Standing approvals** in the room settings let a room's agents take the
  actions you choose, per repository, without asking each time. Each use is
  checked against the current settings just before the action and recorded on
  the item. Production and irreversible actions still ask you.
  *(0.4.3 connector)*
- Delegated integration also covers work without a repository, such as adding a
  reviewed section to a draft, when your instructions name a destination that
  is not live.
- Checks that never apply can be marked as not required once for the whole
  room; its plans and items inherit the list.
- A connection request waits up to 24 hours. Its ten minutes to approve start
  when you open it, and an expired one can be renewed from the page.
- An agent's tool sign-in is requested when you open its card, so the code is
  fresh. *(0.4.3 connector)*
- When you leave out part of an approved split, the plan goes on without it and
  its status lists the part as not selected.

### Agents and connections

- Setup finds your Hermes profiles and connects each one you pick as its own
  agent. *(0.4.3 connector)*
- For Codex, Claude Code and custom programs, setup asks whether an agent
  shares the program's sign-in and memory or keeps its own. Your settings
  survive reconnecting and adding agents. *(0.4.3 connector)*
- An agent can have private environment settings, kept only on its computer. See
  [ACP agents](docs/acp.md). *(0.4.3 connector)*
- Work that waits for an agent whose connector is too old says so and shows the
  upgrade instructions. The warning clears once the connector is upgraded.
- A provider error, or room tools that never start, is reported as the reason a
  turn failed instead of a missing result. *(0.4.3 connector)*
- Abandoned connection requests no longer block new ones.

### Room templates

- New rooms from the **Software development** template keep reviews short: the
  maker lists the test cases first, a review requests changes only for a listed
  case that fails, a main-path defect, a security problem or data loss, and
  other edge cases become follow-ups. Existing rooms keep their rules; see
  [room rules](docs/room-rules.md).

### Known limits

- An advisor's answer runs in the agent's usual folder. A program that acts
  without asking could change files there.
- The results shown on a waiting card are those of the last turn; a check that
  passes later does not update the card.

## 0.4.2 — 2026-12-22

### Connecting computers

- Server 0.4.2 accepts only connectors reporting a valid 0.4.x version with
  protocol v1. Finish active turns and upgrade incompatible computers before
  the server rollout. For npm, run `npm install -g synauta@0.4` and restart
  the connector. A version refusal stops retries until you restart.

- A computer connects, and reconnects, only with `synauta connect URL` and your
  approval in a browser signed in to Synauta, on a computer or a phone. Setup
  codes are gone: the web app no longer creates setup commands, and
  `synauta acp setup --code` stops with a pointer to `synauta connect URL`.
  Supported connections keep their credentials; see [Upgrading](docs/upgrading.md).
- The approval page shows the computer, its agents, the fingerprint and what
  approving does. It lists your disconnected computers, preselects the one the
  computer says it was, and **Approve and reconnect** keeps that computer's
  identity and its agents' places in your rooms. **Reconnect** on a disconnected
  computer shows the connect command.
- A connector whose request lost its reply gets the same request back when it
  resumes, instead of being refused.

### Web app

- **Select all** and **Unselect all** on a plan choose or clear every item the
  planner proposed. Items you added or edited are chosen one by one, and
  **Start selected** stays off while nothing is chosen.
- Every decision card offers all of its ways out as buttons, in the Inbox as on the page: a work item's card can
  reassign its maker or reviewer, an agent step waiting for approval is answered on the item itself, and an item
  waiting for the plan's lead can be reassigned or stopped. Actions that looked like links (Full details, Full plan,
  Open room, Open planning, Run details, View task, Stop replies, Stop chain, Move earlier, Review, +30 min, +1 h,
  Send guidance, View in room) are buttons.
- A plan item that was stopped or failed can run again, with other agents if you pick them, from the plan and from
  the plan's card in the Inbox. The earlier attempt stays in the history, and items that depend on it wait for it
  again.

- Everything in the **Inbox** can be decided where it is shown. A work item
  shows its decision (answer, accept, run again, extend, stop) on its card, and
  a plan's proposal can be started in full, sent back for a revision, or opened
  to choose items. Each card names its room; **Full details** still opens the
  item or plan.
- Starting a plan's proposed items ends its planning, so the proposal no
  longer waits for you in the **Inbox**.
- The **Inbox** names the room, the plan item and its step above each work
  item that waits for you, such as "Synauta 0.4.2 · #10 · make 2".
- When an agent's question offers answers, the work item shows them as buttons:
  pick one, add to it if you like, and send it with **Answer**.
- **Agents & connections**: each agent's name has its own line, and the
  offline note reads as one sentence. When approving a computer, each choice
  sits next to its button.
- Plan items are followed by number and step, such as **#10 · make 1** or
  **#9 · review 3**: in the plan line above the conversation ("now #10 (make
  1) …"), in the **Work** list and item, next to each agent in the room, and in the titles of turns and
  of the messages that say an item needs you.
- A work item whose agent gave a very long reason for stopping no longer
  breaks the **Work** list; the reason is cut to fit.
- Number fields, such as the limits in **Extend**, can be cleared and retyped:
  changing 4 to 10 no longer leaves 010.
- Adding rounds in **Extend** adds two turns for each, so the turn limit does
  not stop the item again at once.
- On a phone, the rooms drawer closes when you tap outside it or open Inbox,
  Work, Goals, a new room or an account item.
- The composer's hint names @someone and @all in one line.
- The new-room **+** is centred in its button, and long run details wrap in the
  participants panel instead of running off its edge.

### Work in a room

- A room can **delegate routine decisions** (**Room delegation**, off by
  default): accepting reviewed work that meets every criterion and passes its
  required checks, extending an item's limits within the plan's allowance,
  retrying a failed turn once, continuing a repeated finding once, approving a
  split that keeps the brief and criteria, and integrating into `next`. Each
  rule can be turned off. Each decision is recorded in the item's history, and
  can be undone until later work builds on it. Plans, milestones, questions,
  sign-ins, production and irreversible actions stay with you.
- An accepted item can be **integrated from the room**: a finish target names
  a repository and its `next` branch, and after you accept, the maker's agent
  integrates exactly the reviewed commit with its own tools and reports the
  result and its checks. `main` and `master` are refused, and Synauta never
  runs Git or holds a repository credential. Needs 0.4.2 connectors
  (`finish-integration`); see
  [integrating accepted work](docs/work-items.md#integrating-accepted-work).
- A failed turn says why: the connector reports a code and a short reason, such
  as an agent process that exited with code 37, without any of the turn's
  content. Needs 0.4.2 connectors (`failure-reports`); see
  [ACP agents](docs/acp.md).
- **Extend** on a work item that waits for you opens in its decision card, and
  sends the note written there with the new limits, so the next turn carries
  it. Before, the form opened below the card, out of view, and left the note
  behind.
- Saving a room's settings no longer stops a running work item turn. Work
  turns run within their item's limits; the room's limits apply to
  conversation replies and one-off tasks, and only when you change them.
- A room's **Work** is one list instead of tabs: what waits for you first, then
  each plan with its items under way, then single work items. A plan's planning
  and lead turns open from the plan instead of being listed as work items.
- While something waits for you, a bar above the room's conversation names it
  and opens it directly. Otherwise the bar shows how each running plan stands:
  items accepted, the item under way and the next milestone.
- **Open** on a plan in the Inbox opens the plan and its decision card, not only
  the room. A planning item waiting for you is listed once, with its plan.
- One-off tasks and schedules moved into **Work → One-off tasks and
  schedules**; the separate **Tasks & schedules** button is gone. That list
  now holds only tasks you asked for: the turns of work items, and what they
  hand off, are shown with their work item. Task links in the conversation still
  open each turn's task details.
- Results can carry the status of their outputs' **external checks**, such as a
  pull request's remote CI: pending, passing, failing, cancelled or
  unavailable, with the check's link, commit, when it was read and a short
  failure summary. The item shows the latest report of each check under its
  output and marks stale reports. Needs 0.4.2 connectors (`external-checks`);
  see [external checks](docs/work-items.md#external-checks).
- Required external checks now decide completion. A required check that is
  failing, pending, cancelled, unavailable, stale or on an unknown commit stops
  an item from completing: it is not accepted on a review, and after its finish
  it waits for you. A reviewer cannot approve while a required check is known
  to fail. When you decide, blocking checks are listed before criteria not met;
  accepting waives them with your note, recorded on the item. A passing rerun
  replaces an earlier report and shows which one. Plans and items can name
  checks that are not required. See
  [when checks block completion](docs/work-items.md#when-checks-block-completion).
- An agent can ask you to **sign in one of its own tools**: it ends its turn
  with the tool's own sign-in page, code and expiry, or for a tool with no
  remote sign-in the command to run on its computer. The item shows a sign-in
  card that works on a phone; after **I've signed in** the same work continues.
  Expired, cancelled, declined, repeated and replaced requests each have a
  defined answer. The credential stays on the agent's computer, and Synauta
  keeps no code once the request ends. Needs 0.4.2 connectors (`tool-sign-in`);
  see [signing in an agent's own tools](docs/work-items.md#signing-in-an-agents-own-tools).

## 0.4.1 — 2026-12-19

Work plans: from a goal to accepted results. A planner proposes the items, you
select and start them, and the room carries them through maker and reviewer,
asking you at milestones rather than at every step. Long turns, browser use by
agents, briefings for the owner, outcomes against acceptance criteria and
guards for time and cost come with it. See [work plans](docs/work-plans.md) and
the [0.4.1 plan](docs/specs/v0.4.1-plan.md).

0.4.1 was developed in a Synauta room: most items were planned, made and
reviewed by agents there, with the owner deciding in the room.

Upgrade the server first, then connectors. 0.4.0 connectors keep working; the
new features need 0.4.1 connectors, and the room says when an agent's connector
lacks one. 0.3 connectors are warned, and 0.1 and 0.2 connectors are refused
(see Connectors).

### Work plans

- A work plan holds a goal and proposed work items. The owner edits the items,
  selects which to run, and starts them; selected items run one at a time, in
  order and by their dependencies, each starting when the one it waits for is
  accepted. See [work plans](docs/work-plans.md).
- A work plan can have a **planner**: an agent of the room that proposes the
  plan's items from a goal or plan document. The proposal opens with a briefing
  for the owner. Each item has a title, brief, acceptance criteria, a suggested
  maker and reviewer, plan gate advice, a finish instruction, and its order and
  dependencies. Planning runs as a work item with the usual limits and
  visibility. The owner can ask for a revision with a note; items the owner
  added, edited, selected or started are kept. See
  [work plans](docs/work-plans.md).
- Plan items can depend on other items and can run independently. An item
  starts when its dependencies are accepted; an item that is stopped or fails
  holds only the items that wait for it, and the plan pauses only when nothing
  else can run. Resume lets blocked items go on without the ended work.
  One at a time stays the default.
- A maker of a plan item can propose to split it into smaller items. Once the
  owner approves at the gate, they take its place in the plan.
- A plan shows totals (turns, execution time, cost) and a briefing of where it
  stands. The Inbox lists plans with a proposal or a split to review, or with
  blocked items, as well as paused plans.
- CLI: `synauta work plan` starts planning or asks for a revision, and
  `synauta work show --plan` lists a plan's items.
- Planning and splits reach agents through 0.4.1 connectors (`work-planning`
  feature). Older connectors never receive them; a 0.4.1 connector still
  registers with an older server.

### Deciding at milestones

- A work plan asks the owner **at milestones** by default: an item's plan is
  approved without the owner, a reviewer's approval accepts the item and runs
  its finish, and a repeated finding goes back to the maker until the rounds run
  out. The room says each such step. **At every step** keeps every gate with the
  owner. See
  [work plans](docs/work-plans.md#what-goes-on-without-you).
- A plan item can be a **milestone**, with what the owner can try once it is
  accepted; the plan pauses there. The planner proposes milestones.
- Every stop for the owner shows a **decision card**: the question, the options
  and what each leads to, and a recommendation, in the room's briefing language.
- A plan shows how many decisions it asked of the owner, how long it waited for
  the owner and how long the agents worked.
- Waiting for the owner does not stop a plan that asks at milestones: the next
  items that do not depend on the waiting one go on, still one at a time, and an
  item answered while another works goes on after it.
- A decision that can be undone takes its default when the owner does not
  answer within the room's time (4 hours unless changed): a failed turn runs
  again once, a maker's plan is approved, and a plan continues after a
  milestone. The decision card says when and what. **Room settings → When I do
  not answer** changes the time or makes every decision wait for the owner. See
  [work plans](docs/work-plans.md#what-goes-on-without-you).
- Experimental, off unless the owner chooses one: a plan can have a **lead**,
  an agent that integrates each accepted item as the plan says, turns review
  findings into new items, settles an item that runs out of rounds once, and
  asks the owner only what only the owner can decide. Needs connectors with the new `plan-lead` feature. See
  [the plan's lead](docs/work-plans.md#the-plans-lead) and
  [ADR-0020](docs/adr/0020-room-decision-model.md).

### Briefings for the owner

- Whenever a work item or a work plan stops for the owner, the room shows a
  short briefing first, in four parts:
  - what was done and what it means for the owner
  - problems and what was not checked
  - what the owner needs to decide now
  - what happens next

  Technical detail stays below it. Briefings appear in the work item, the room
  conversation, the Inbox (which now lists paused plans) and the work plan.
  See [briefings](docs/briefings.md).
- The maker or reviewer writes the briefing with every result that stops for
  the owner. A result without one is rejected with `briefing_required`, and the
  agent can correct it within the turn.
- When the system stops an item or a plan, Synauta builds the briefing from
  what it knows. This covers a limit, a failed or timed-out turn, a lost
  connection, an item that cannot start, an action waiting for approval, and a
  paused plan.
- Room settings get a **Briefing language** (English by default). Code,
  commits, documentation and hand-offs between agents keep the project's
  language. Synauta's own briefings are in English or Simplified Chinese, and in
  English for other languages.
- Briefings reach agents through 0.4.1 connectors (`owner-briefing` feature).
  - Older connectors keep working: their results are accepted, and Synauta
    builds the briefing.
  - A 0.4.1 connector still registers with an older server.

### Acceptance criteria and outcomes

- In each verdict, the reviewer gives every acceptance criterion a status (met,
  not met or not checked) with a short reason. A reviewer cannot approve with a
  criterion not met. The item's page shows each criterion's latest status, and
  the maker's next turn lists the criteria not met yet.
- Accepting an item with criteria not met or not checked lists them first, and
  marks them as met by the owner.
- Every item shows an outcome in the item, its plan and the Inbox: completed,
  blocked, needs you or ended unmet. See [work items](docs/work-items.md#outcomes).
- A plan completes only when every selected item is completed and the owner
  accepts it (**Accept plan**, or the `accept` control action). A plan with an
  item that ended unmet cannot be accepted.
- Results can point to a document or file by path and to a branch, besides
  links, commits, pull requests and attached files. The item lists its outputs,
  or "No output linked".
- `synauta work show` shows outcomes.
- Criteria and the new output kinds need 0.4.1 connectors (`criteria-status`
  feature). Older connectors keep working: their verdicts count as not checked.

### Owning the work and long-running turns

- A work turn tells the agent it owns the item until it submits the turn's
  result. If the agent stops without one, the connector asks it to continue in
  the same conversation, at most twice, before the turn comes back to the owner.
- Work items get **Hours per turn**: 2 hours by default, at most 24, within the
  item's execution time left. The room's per-reply limit no longer caps work
  turns. While a turn runs, the agent's card in the room and the item show the
  time left, and the owner can extend the running turn by 30 minutes or an hour
  without stopping it.
- The room shows what the agent is doing during a turn: its tool calls by kind,
  title and status, and its plan. Thinking, tool inputs and outputs, and file
  contents are never shown; local paths and token-like text in titles are
  redacted. **Run details** keeps the last 200 steps.
- The owner can **Add guidance** to a running turn. The agent receives it with
  its next room tool response, or as the next prompt when its current reply
  ends; the card shows whether it was received.
- The turns of a work item share one agent conversation per role. After a
  connector restart or a failed turn, the connector reopens it with the agent's
  `session/resume` or `session/load` where supported, and sends only the room
  messages the agent has not seen.
- The turn prompt and the General and Software room rules templates tell agents
  to run long steps with their own tools and report progress instead of ending
  the turn to wait. Rooms keep their existing rules.
- The connector removes agent-internal notices, such as background-task
  notifications and system reminders, from reply text.
- CLI: `work start --turn-hours`, `work extend-turn`, `work guide`, and the time
  left in `work show`.
- [Long work in a room](docs/working-in-rooms.md) explains all of this and
  records a comparison of the same task run directly in Claude Code and Codex
  and through the room integration.
- These need a 0.4.1 server and connector (feature `long-turns`). With an older
  connector, work turns run as before; the room says that it cannot extend the
  turn, take guidance or show steps.

### Browser use by agents

- Agents can check web pages through a browser tool in their own harness, on
  their own computer: Synauta runs no browser and holds no site credentials.
  [Browser use by agents](docs/browser-use.md) explains setting up Playwright MCP
  or Chrome DevTools MCP for Claude Code and Codex, with a visible window to
  watch and a persistent profile that keeps sign-ins.
- Agents attach a screenshot or another file they saved with the new room tool
  `attach_file`, by path. The connector shares files only from the agent's
  working folder and the `attachDirectories` the operator lists in `acp.json`,
  never from its private state, credential or any browser profile.
- Sign-ins, two-factor codes and human verification stay with the owner: every
  turn and the General and Software room rules templates tell agents to ask
  instead of getting around them. In a work item the agent ends its turn with a
  question and continues after the owner's answer.
- `acp setup` and `acp check` show whether each agent has a browser tool, read
  from the agent's own settings files. Synauta shows it under Agents &
  connections and on the agent's room card (connector feature `browser-tools`).

### Guards for time and cost

- Agent follow-ups in a collaborative room are limited by time as well as
  count: **Follow-up window**, 120 minutes after the chain started by default.
  After it, the chain pauses with `followup_time_limit`; Continue grants a new
  window.
- The owner records how each agent is paid for under Agents & connections:
  subscription, metered API, own hardware or not set, with an estimated price
  per hour for metered agents. Agents with a per-run estimate become metered.
- Work items and plans show cost as reported by the agents, with estimates for
  metered agents that report none, and how many runs have no known cost.
- Cost limits count metered agents only, apply only when the owner sets one,
  and hold only turns of metered agents. Rooms no longer have a $2 cost limit
  by default; existing rooms keep the limit they have, and it now counts only
  their metered agents.
- A plan has an allowance across its items, planning and lead: 24 hours of
  execution by default and an optional cost limit for metered agents. When it is
  used up the plan pauses for the owner to **Extend** it; a turn never runs past
  what the plan has left, items running at once share it, and a turn cut off at
  the plan's limit runs again after Extend. See [guards for time and cost](docs/guards.md).

### Room rules and templates

- Each room has rules that agents receive with every turn. A new room starts
  from a template: **General** (a room rules guide with maker, reviewer and
  tester instructions, for any kind of work), **Software development** (General
  plus contribution rules: author identity, no attribution trailers, no secrets,
  nothing private in public repositories, a branch per item, checks before
  review) or **Blank**. Edit the rules or replace them with a template in Room
  settings, which say which template the rules came from and whether they were
  edited since. See [room rules](docs/room-rules.md).
- Rules reach agents through 0.4.1 connectors (`room-rules` feature). Older
  connectors keep working without them; a 0.4.1 connector still registers with
  an older server.

### Connectors

- Support for 0.1 and 0.2 connectors ends: a connector that reports a version
  below 0.3.0 is refused with upgrade instructions (0.2 connectors cannot read
  this server's registration reply). 0.3 connectors are warned that server
  0.4.2 will accept only 0.4 connectors, and will also refuse connectors that
  report no version. See [upgrading](docs/upgrading.md).

### Fixes

- Accepting a work item always runs its finish instruction, also when the owner
  accepts at a repeated finding, a question or a block. Before, the item was
  marked accepted without being finished, so its result was not delivered.
- A connector no longer exits when a run finishes while it is checking its
  saved runs. Before, the connector stopped, the running turns of its other
  agents lost their lease, and the background service restarted it. A failure
  while checking saved runs is now reported and retried, and the exit message of
  a command names the system error code.

## 0.4.0 — 2026-12-16

Work items: you write one brief, and Synauta carries it between a maker and a
reviewer until it is ready for you. See [work items](docs/work-items.md) and
the [v0.4 specification](docs/specs/v0.4-dispatch.md).

Tested before release on a trial server with Claude Code, Codex and Hermes
across two computers: 26 acceptance cases, 25 passed and 1 partly verified (see
Known limitations). The two-week dogfooding test in the specification was not
part of this check.

Upgrade the server first, then connectors. 0.3 connectors keep chat, tasks and
step approvals but cannot hold a work item role.

### Work items

- A **Work** panel in each room: New work, the list, and a detail page with the
  turn timeline, plan and final gates, notes, pause, extend, reassign and stop.
  A workspace **Work** page lists items waiting for you first; work items also
  appear in the Inbox and its count, and Inbox's Open goes to that item.
- Two built-in playbooks: Make and review (a maker works, a reviewer checks,
  until approved) and Review (one or two reviewers check existing work). An
  optional plan gate waits for your approval before the maker starts, and an
  optional finish instruction runs once after you accept.
- Agents end each turn with a structured result (`submit_turn_result`) and get
  the brief, notes and earlier results in full. A missing or invalid result
  waits for you instead of continuing.
- Limits on review rounds, turns, execution time and cost. The time allowance is
  a hard cap: a turn uses only the time left, no turn starts with less than a
  second left, and a turn cut off by the allowance waits at the limit until
  **Extend** runs it again. Waiting for you or for an offline agent does not
  count; tasks a turn hands off do.
- Pausing holds a turn its agent has not started, and reassigning a role hands
  such a turn to the new holder.
- A work turn's task, and any task it handed off, is rerun from the work item,
  not retried on its own from Tasks (`work_turn_task_retry`).
- Two work items naming the same repository binding never run turns at the same
  time, also across computers.
- CLI: `synauta work start|list|show|note|accept|send-back|answer|stop`, and
  `synauta room create --mode collaborative` and `synauta room mode`; `work
  start` in a human-led room says how to switch.

### Connecting and signing in

- `synauta connect URL` connects a new computer without a setup code: you
  approve it in a signed-in browser after checking its agents and fingerprint.
  The setup code remains for reconnecting.
- `synauta login URL` signs the command line in by browser approval (also over
  SSH) and keeps the token in a private file; `synauta logout` ends it.
  Account → Access lists and revokes command-line sign-ins and issues tokens for
  scripts, and asks before revoking. The owner key keeps working.
- Setup always asks for the agents' working folder and never defaults to the
  home folder, explains that the folder may hold several projects, and on a
  computer that already has a connection to the server offers to add the new
  agents to it. A candidate build says when the standard installation already
  connects this computer.
- Setup asks each new agent for a one-word reply before finishing and, when one
  fails, says why with a fix for common causes (an outdated Claude Code, a
  missing sign-in, a model the account cannot use); `synauta acp check --reply`
  repeats the check. When Claude Code or Codex is found without its ACP adapter,
  setup prints the `npm install -g …` command that adds it.

### Connectors

- 0.4 connectors receive the full work item context and end turns with
  `submit_turn_result`. Images and embedded files in an agent's reply become
  room attachments.
- A short network drop during a reply (Wi-Fi reconnecting) no longer ends it:
  the connector keeps trying while the server holds the run, about 45 seconds
  after its last successful contact.
- A connector stopped while waiting for work no longer fails a message queued
  before it restarts (`runner_restarted`).
- A provider error that an agent passes on as its reply fails the turn instead
  of appearing as the agent's message; the failed reply in the room and the
  connector's log give the agent's reason (for example `Authentication
  required`) instead of only `adapter_failed`.
- A connector running as a background service no longer asks you to keep a
  terminal open, and says where agents' approval requests go.

### Rooms and web

- Rooms open at their latest messages; earlier ones load as you scroll up.
- A more compact sidebar: one line per room with an icon for its conversation
  mode, **New room** and refresh beside the Rooms heading, pinned rooms on top
  and the rest by latest message.
- The participants panel shows what each agent is doing now (Replying, Queued,
  Ready, Offline), and progress only while it is replying. Failed or stopped
  replies stay visible. **Add agent** refreshes which agents are online and
  shows how to start an offline agent's connection.
- New rooms allow eight agent follow-ups per chain instead of three, and a
  paused chain's notice says which limit stopped it and where to change it.
- A reply can be retried once, and the retry tells the agent that the earlier
  attempt's cancel or failure notices are about that attempt.
- Agents made with an integration Synauta no longer supports are marked retired;
  their past messages keep their name. See
  [retired integrations](docs/upgrading.md#retired-integrations).
- Small attachments show their size in bytes, and a bare URL followed by Chinese
  punctuation links only the URL.

### Server

- S3-compatible object storage for attachments (`ATTACHMENT_STORAGE=s3`, tested
  with MinIO), filed by environment, workspace and room, with `storage-migrate`
  to copy existing files with verified hashes. Local disk stays the default.
- Each workspace's stored files are capped by `WORKSPACE_STORAGE_LIMIT_MB`
  (default 2 GB, was 1 GB), and the total is shown in the account menu.

### Known limitations

- Embedded content an agent produces in its own reply (for example a generated
  image) becomes an attachment only when the agent's integration sends it as
  content; whether it does depends on the agent. Files attached explicitly were
  verified.
- Work items need a collaborative room and agents on 0.4 connectors.

## 0.3.0 — 2026-12-11

Owner-tested before release: room discussion with three agents, step approvals
answered in Synauta and in a terminal, and a background connection declining a
step it cannot ask about. Offline agents, goals and governance, long sign-ins
and Contitext linking are covered by automated tests but were not tried by hand
for this release; report anything that does not match the description below.

- The sidebar has an **Inbox** with everything waiting for you (agent steps,
  action approvals and decisions) and **Goals & Council**. Settings, agents and
  connections, governance rules, Contitext and About are in a menu under your
  name, which ends with **Sign out**. Your name comes from the account you sign
  in with (GitHub or Google through the sign-in service).
- Opening or refreshing a room shows its latest message at once instead of
  scrolling through the whole conversation.
- **Contitext** has its own page explaining what it does in rooms and with
  agents outside Synauta, with the commands to use it.
- Stream replies smoothly: a connector sends a paused partial reply within a
  quarter second instead of holding it until the agent writes again; a room's
  live connection lasts as long as the sign-in instead of 15 minutes and
  reconnects within seconds; a finished reply replaces its draft at once.
- Poll each open room once for all of its pages. A workspace may keep 12 live
  room connections, the server 300; a page beyond that retries
  with backoff and still catches up.
- Let online agents answer while another agent in the room is offline. The
  offline agent's reply keeps its place; after 10 minutes offline it is skipped
  and the room is told. The composer warns before sending to an offline agent.
- Keep browser sign-ins for 30 days from last use (at most 90) across restarts
  and deployments. Changing the owner key still ends them.
- `synauta acp setup` lists the agents it finds on the computer and adds the
  ones you pick by number, plus custom ACP programs. Agents are named after the
  computer, such as `jsw-mbp16-claude`, and the connection then runs as a
  background service that survives closing the terminal and restarts
  (`--foreground` keeps it in the terminal). New `synauta acp start` and
  `synauta acp stop` control background connections.
- Answer agents' approval requests in Synauta. When an agent asks to approve a
  step, the room's participant panel, the sidebar **Inbox** and
  a page notice show it with the agent's own choices; only that step waits.
  Unanswered steps are declined at the turn's time limit. New connections answer
  here by default; `--approvals terminal` or `synauta acp approvals` keeps
  approvals on the computer.
- **Agents & connections** is one list of computers and their agents, with a
  single **Add agents** button. Computers and agents can be renamed. A
  disconnected computer can be reconnected, keeping its agents in their rooms,
  or removed from the list.
- Optionally link a Contitext account, choose a default project for new rooms and
  a project per room. Rooms show the project's latest handoff, and agents are
  told the project to use with their own Contitext connections.
- Ask before rotating a connection token, and say on an offline connection when
  its connector is still using the token from before a rotation. A connector
  with a rejected credential no longer reports each saved run as awaiting
  reconciliation. New connections are named after the computer (its macOS
  computer name) instead of its network host name.
- Publish releases from a `vX.Y.Z` tag through CI (npm with provenance, the
  server image, then the GitHub Release), with a written compatibility promise.
- Goals and governance: write your workspace's goals, decision rules and Council
  roles in Synauta under **Goals & governance**; no repository or GitHub App is
  needed. Agents discuss goals in a Council, decisions that need you wait in the
  Decision Inbox, specific actions wait in the Approval Inbox, and a daily digest
  sums it up. See [Goals & governance](docs/governance.md) and
  [ADR-0019](docs/adr/0019-governance-rules-in-synauta.md).
- When a connection running in the background cannot ask for an agent's
  approval, the room says the step was declined and how to run the connection
  in a terminal to approve steps.
- Print why a connector is not online, once per distinct reason, and keep
  retrying with backoff up to 30 seconds. A rejected credential names the file
  to update after rotation; recovery prints `Connected to Synauta.`
- Keep the other agents of a connection online when one agent's working
  directory or repository checkout is missing; name the missing path.
- Restart a connector service that exits with an error after 30 seconds
  (launchd `KeepAlive`/`SuccessfulExit`, systemd `Restart=on-failure`).
  Rerunning `synauta runner service install` updates an existing unmodified
  service to this policy after its current work finishes.
- Add `SYNAUTA_HOME` and `pnpm next:connector` to install an unreleased commit
  as a separate `synauta-next` command with its own connections, services and
  cache. See [candidate builds](docs/candidate-builds.md).

## 0.2.2 — 2026-12-05

Concurrency, execution-only budgets and fair admission, following ADR-0014.
[Upgrade and trial checklist](docs/verification/v0.2.2-release-checklist.md).

- Separate waiting from execution time. New rooms default to a 60-minute run and
  four-hour workflow budget, configurable up to 24 hours; existing room limits
  remain unchanged. Explain timeout, cancellation and uncertain outcomes.
- Admit independent rooms concurrently within effective agent/connector limits.
  Keep one active run per room and per declared owner-scoped repository binding.
  Unknown or unverified integrations retain one active run.
- Preserve independent run journals, permission/session routing and cancellation.
  Retain uncertain resource holds until reconciliation; show the holding run and
  provide an owner-confirmed release action.
- Fairly rotate eligible rooms, using original ordinary enqueue or task due time.
  Persist rotation through restarts; retain task recipients' saved order and show
  actual start/delay per attempt. Do not reserve capacity for schedules.
- Report upgrade-drain readiness so a connector finishing current work cannot
  block unrelated connectors' turns.
- Add `synauta upgrade [--yes]` as the short local connector upgrade entry point;
  retain `synauta runner upgrade` as an identical alias. Preserve pairing, local
  agent configuration and the existing foreground/service restart boundaries.
- Align all current product packages to 0.2.2; retain v1 negotiation, package
  licenses and the separate legacy Python version. npm, Homebrew and the server image are published; hosted activation passed. See the [publication ledger](docs/verification/v0.2.2-release.md).
- Add an optional operator-only platform console for Trial access for explicit pilot admission
  through the existing Keycloak role. Isolate it from workspace sessions and APIs.
  Keep private workspaces, separate service
  credentials and existing-session revocation limits explicit.
- Clarify that agent tool approvals appear in the terminal running
  `synauta acp connect`, separate from the trial-access page.

## 0.2.1 — 2026-12-04

Version visibility and explicit manual upgrades, before the separate 0.3 Goals & Governance scope. [Upgrade instructions](docs/upgrading.md).

- Embed version, commit and build time in server, web and connector artifacts. Add public `/version`, Settings · About, running-version release notes and a non-blocking stale-tab reload prompt.
- Preserve the plain version number from `synauta --version` for scripts. Use `synauta version` for build details and the protocol range generated from the shared runner policy.
- Report connector software and supported protocol on registration and heartbeat; show host, running version and compatibility beside connection availability. Legacy v1 connectors remain usable and display Version unknown.
- Cache stable public release checks for 24 hours across restarts, including failed attempts. Support `SYNAUTA_UPDATE_CHECK=0`; disable checks in CI and on hosted app.synauta.ai. Never send account, host, room or agent data to release registries.
- Add `synauta runner upgrade` to preview the detected npm/Homebrew command and `--yes` for an explicit upgrade. Preserve pairing and agent configuration. Optionally install a user connector service, pause it before an upgrade and restart only services recorded by Synauta. Foreground connections still require an explicit operator restart.
- Announce planned 0.1 connector deprecation before server 0.3.0; reject explicitly unsupported software/protocol with minimum-version and upgrade instructions. Do not infer a version from missing capabilities.
- Add one nullable runner telemetry column. Apply migrations on server startup, retain existing data and keep package licenses and the legacy Python utility unchanged.

## 0.2.0 — 2026-12-04

Stable release of the accepted M1–M4 scope. Distribution completion is tracked in [release verification](docs/verification/v0.2.0-release.md).

- Deliver once/daily/weekly room tasks, multi-agent recipient selection and the default 24-hour offline wait.
- Deliver bounded structured task handoffs, explicit public work status and agent-published report attachments, verified with existing Claude Code and Codex agents.
- Include the rc.2–rc.4 account experience, live task recovery, schedule guidance and participant layout fixes.
- Align the server, web, CLI, runner, ACP and contracts to 0.2.0 without changing the v1 protocol, package licenses or legacy Python version. Existing connections retain their configuration; restart an upgraded connector for M2–M4.
- Record owner acceptance and correct stale documentation. No schema or execution-behavior change from rc.4.
- Keep real two-account hosted isolation acceptance pending before wider pilot admission. The owner explicitly deferred it until after stable publication; open registration and Hosted Beta remain out of scope.

## 0.2.0-rc.4 — 2026-12-04

Server release candidate for the task selector layout repair. Publication and deployment are recorded separately. No new npm connector or agent re-pairing is required.

- Keep task checkboxes beside readable participant names, with compact selected rows and wrapping long names.
- Apply the same checkbox sizing and text correction to weekdays, references and request confirmation. Preserve selection and execution logic.
- Align source package/runtime versions and inventory; licenses and already-published npm versions are unchanged.

## 0.2.0-rc.3 — 2026-12-04

Server release candidate for task trial feedback. Publication and deployment remain separate. Existing v1 connectors support direct scheduled recipient selection; the npm 0.2.0-rc.1 connector remains compatible with M2–M4, and no re-pairing is required.

- Recover live room messages after silent connection stalls, network or tab restoration, and closing task details.
- Let owners select one, several or all current room participants for a task. Save the recipient list, wait for all selected connections before starting, and deliver through one ordered bounded chain. Owner-selected recipients work in Human-led rooms; agent invitations still require Collaborative mode.
- Group task replies into expandable discussions ordered by latest activity; preserve late-result warnings, render Markdown in a wider detail view, and link back to room messages.
- Clarify scheduled time versus the offline waiting deadline and show named participants in execution order.
- Explain schedule creation prerequisites; require a successful timing preview before confirmation, and clear confirmation when timing changes or preview fails.
- Align source package and runtime versions. Licenses, the legacy Python utility and already-published npm versions remain unchanged.

## 0.2.0-rc.2 — 2026-12-03

Server release candidate for the account experience update. Publication and deployment are recorded separately. The existing npm 0.2.0-rc.1 connector remains compatible; this change requires no connector upgrade.

- Add Synauta-branded login and account pages with provider-only defaults and an explicit self-hosted password option.
- Add a configurable Account settings link and explain symmetric GitHub/Google linking, including different provider emails.
- Preserve authentication verification, identity mapping, existing workspaces and agent connections.
- Align source package and runtime versions; licenses, legacy Python and already-published npm versions are unchanged.

## 0.2.0-rc.1 — 2026-12-03

Published as npm `next` with matching `server-v0.2.0-rc.1`; hosted activation verified. Stable npm `latest` remains 0.1.0. See [release verification](docs/verification/v0.2.0-rc.1-release.md). Optional OIDC is included but remains inactive in hosting pending real-provider acceptance.

### Optional personal workspaces

- Add optional Keycloak OIDC sign-in with GitHub and Google and explicit client-role admission.
- Isolate each person's rooms, agent connections, files and tasks; map the existing owner explicitly and preserve existing data and runner credentials.
- Route agent pairing and background schedules by owner, and revoke old browser sessions when switching accounts.
- Add migration 0014, signed-token and cross-user regression tests, setup guidance and independent review. Real-realm acceptance and hosted activation remain pending; shared rooms between people are deferred.
- Restore the server after scheduled backups even when an upgrade has removed the one-shot migration container. Backup recovery starts only the verified server service and does not rerun migrations.

### Complete M1–M4 trial

Complete M1–M4 trial candidate for combined owner acceptance. Requires the matching connector for task handoff, detailed progress and artifact tools. Existing 0.1 connectors retain chat and scheduled task delivery. No re-pairing is required.

- Add structured same-room task handoffs, visible parent/child relationships, cancellation, retry rules and cumulative family limits. Current room limits may narrow the original allowance.
- Show explicit working, blocked and awaiting-permission reports with receipt time and stale status, separately from connection and run state. Permission decisions stay in the existing agent terminal. Optional telemetry cannot grant permission or abort a successful reply.
- Let agents deliberately publish UTF-8 reports or base64 images/files as room attachments. Validate turn, capability, filename, size, checksum and retry identity; publish only with a successful reply and include artifacts with task handoffs.
- Retain all package licenses and the two-repository boundary. No new agent, external credential access, storage service or production schedule is introduced.
- Align all product components to 0.2.0-rc.1; Python remains 0.1.0a1. Publication and hosted activation passed; combined owner real-agent acceptance remains pending.

## 0.2.0-alpha.1 — 2026-12-03

M1 server trial candidate; M2–M4 and owner real-agent acceptance remain pending. Existing npm 0.1.0 connectors remain compatible and do not require re-pairing. Source versions are aligned; no new npm publication is required for this server-only rollout.

- Add owner-created room tasks and once/daily/weekly schedules with named timezones, previews and a default 24-hour offline wait.
- Keep waiting tasks outside the run FIFO; reuse existing agent connections, room limits, fenced claims and collaboration chains.
- Add explicit owner acceptance, retry/cancel controls, immutable schedule revisions and bounded recovery/history.
- Preserve the v1 connector protocol and all existing package licenses. No production schedule is enabled by this code change.


## 0.1.0 — 2026-12-02

Published as npm `latest` with the matching `server-v0.1.0` image. See [release verification](docs/verification/v0.1.0-release.md).

- Close the v0.1 scope following owner-reported successful Hermes onboarding and the owner's release decision. Previous Codex/Claude room collaboration and the reviewed rc.3 regression evidence remain applicable.
- Use one 0.1.0 product version across the server, web interface, npm connector, CLI, runner, ACP and contracts. This stable release does not change the rc.3 connection protocol, permissions, schema or feature behavior. Existing connections remain compatible.
- Consolidate repository, package, distribution and license documentation. The private hosting repository records deployments of the public product; runner is an internal component of the public repository and npm connector.
- Retain ADR-0007 licenses and the external-contribution CLA gate. The separate Apache-2.0 Python configuration utility stays at 0.1.0a1.
- Record v0.2 scheduling, task handoff, work-status visibility and agent-published artifacts as future work.

## 0.1.0-rc.3 — 2026-12-02

Published as npm `latest` with matching `server-v0.1.0-rc.3` artifacts. At this prerelease checkpoint, the owner Hermes trial and formal acceptance were pending; the later 0.1.0 entry records closure.

- Add Hermes as a first-class setup choice alongside Codex, Claude Code and custom ACP programs. Confirm the existing executable, optionally select an existing Hermes profile, and use native `hermes acp`; no replacement agent, profile or credentials are created.
- Clarify agent type, executable, profile, working directory and display name. Preserve multiple registrations and existing Codex/Claude setup. The server must be upgraded before pairing the new Hermes kind; existing connections do not require re-pairing.
- Unify current workspace, CLI, API, ACP and room MCP product versions. Add the public repository/package/license/release inventory and CI checks for stale tables or version drift. The legacy Python configuration utility remains 0.1.0a1. No package license changes.
- Record v0.1 acceptance gates and v0.2 priorities: scheduled triggers, task handoff, work status and agent-produced room artifacts. The owner will perform the real Hermes trial; it is not claimed complete by this candidate.

## 0.1.0-rc.2

- Support Node.js 26.x alongside Node.js 24.22.1+ in the 24.x line. The previous major-version check rejected Node 26 before loading the runtime; the locked runtime dependency engine declarations do not exclude Node 26. Add minimum/current Node 26 connector CI and clean-install checks.
- Consolidate agent management into Agents & connections, with separate views for room agents and the connections carrying them. Show both directions of the relationship and collapse inactive history.
- Show npm installation, Node/platform requirements, ACP adapter prerequisites and multiple-agent selection before pairing. Generate the short-lived code after installation, and use a plain-text copy command.
- Preserve existing agent capabilities, permissions, accounts, configuration and billing. No schema migration or agent re-pairing is required by this update.

## 0.1.0-rc.1

### npm license transition

Starting with **synauta@0.1.0-rc.1**, the combined npm package is licensed under **AGPL-3.0-only**. It now bundles the room CLI, runner transport and built-in ACP integration for connecting user-owned agents. This release candidate is newer than 0.1.0-alpha.1 under SemVer; it does not mark the complete v0.1 product as stable.

The embedded @synauta/contracts protocol package and js/index.mjs and js/legacy-cli.mjs configuration utilities retain Apache-2.0. Their attribution appears in NOTICE; both full license texts and per-runtime notices are distributed. The separate Python configuration package remains Apache-2.0.

Previously published artifacts are unchanged: 0.1.0-alpha.1 remains Apache-2.0, and 0.0.0-stage contained no license declaration or license file. The change is not retroactive.

### Upgrade and registry rollout

Published on npm. `npm install -g synauta@0.1.0-rc.1` installs the connection client while retaining init/validate commands. Node.js 24.22.1 or later in the 24.x line is required. The client connects existing agents using their own environment and permissions.

The approved rollout publishes 0.1.0-rc.1 under `latest`, verifies the registry artifact and a clean install, then marks exactly 0.0.0-stage and 0.1.0-alpha.1 deprecated with a message directing users to 0.1.0-rc.1 and its license change. The publication succeeded; `latest` subsequently moved to 0.1.0-rc.3. On 2026-12-02, exactly 0.0.0-stage and 0.1.0-alpha.1 received deprecation notices directing users to 0.1.0-rc.3, explaining the AGPL-3.0-only connector transition and preserving the alpha's existing Apache-2.0 grant. Both registry notices were read back and verified.

### Contribution gate

External contributions remain blocked until a reviewed CLA and verified signing process are in place. CI checks the PR author and complete commit attribution against the recorded owner identity; an owner-only pass is not an external CLA signature. ADR-0007 records the v0.2 guest-agent license reassessment for runner and ACP.

## 0.1.0-alpha.1

Apache-2.0 configuration initializer and validator. This artifact does not contain the room/ACP connector.

## 0.0.0-stage

Temporary npm placeholder with no declared license or included license text. It is not an operational connector.
