# Contitext projects in rooms

[Contitext](https://github.com/contitext/contitext) keeps a project's decisions,
questions and handoffs across agents and conversations. Linking it to Synauta is
optional; nothing about Contitext appears until you link an account.

## Link your account

Open the menu under your name at the foot of the sidebar, then **Contitext → Connect Contitext**. Your browser goes to
Contitext: sign in and select **Allow**. Synauta receives a token with the
`context` scope only and stores it encrypted. It uses the token to:

- list your projects, and see who can read the project of a room;
- read the latest handoff of a room's project;
- write results and decisions to the project, in rooms where **Record
  milestones** is on, and a message when you choose **Save to project** on it.

**Disconnect Contitext** removes the link from
Synauta; revoke the "Synauta" token in your Contitext account to end its access
there as well.

You can choose a **default project for new rooms**. It is selected when you
create a room; you can change it or choose none.

## Choose a project for a room

With an account linked, creating a room asks for its Contitext project. **None**
keeps the room out of Contitext. Change the project later in **Room settings →
Contitext project**.

When an agent replies, its instructions name the project and include the latest
handoff Synauta has seen, so an agent with its own Contitext connection can read
and search the right project. An agent without a connection works as usual.

Synauta never passes your Contitext token to agents. Agents keep their own Contitext connections and permissions.
The project reference reaches agents through connectors that advertise `contitext-project`.

## See the project in the room

The top of the room's right panel shows the project, the last entry Synauta wrote
from this room and its time. On a small screen, select the status line under the room's name.
When there is no entry, or a new one cannot be written, it says why: for example
that you need to sign in again, that the project is not available, or that your
account has no permission to write. The project's latest handoff can be opened
there too. The same place shows the room's repository, when it has one. A room
with neither shows nothing there.

## What the room records

**Record milestones** in **Room settings → Contitext project** decides whether
Synauta writes to the project.

- It is on when you choose a project for a room, also while creating it.
- A room that had a project before this setting existed asks you once. Nothing is
  sent until you answer. Both answers are kept, and you can change them later.
- When it is off, Synauta sends nothing from the room.

Beside the setting you see what is sent and who can read the project. What is sent
leaves the room: Synauta says so when the project belongs to somebody else or is
shared. If Contitext does not tell who can read it, Synauta says that too. People
who are added to the project later can also read earlier entries.

These entries are sent by themselves while recording is on:

- An ended plan gets one handoff. Its items get no separate handoffs. Standalone
  work gets a handoff when accepted or stopped. A stop can include a reason.
- Answers, scope changes, requests for changes with a note and accepted
  exceptions become decisions. Routine approvals, reviews and retries stay out.
- Days end at **00:00 UTC**. A room gets one checkpoint for the day if a plan
  still open then had an item accepted or began waiting for the owner that day.
  A continuing wait alone does not generate another checkpoint.
- A decision or question that an agent suggests in its result, at most one a turn,
  goes with the next of these entries or at the end of the day. When an owner
  decision was recorded for this item since its previous turn ended, the next
  turn's suggested decision stays in the result only. The owner entry takes
  precedence even if the agent paraphrases it. Questions are unaffected.
  This rule can also skip a different decision suggested in that turn. It
  cannot catch a repeat in a later turn or another item. Use **Save to project**
  for a separate decision that needs its own entry.

The text comes from saved results and briefings, up to 4000 characters. Sign-in
codes, access tokens and local paths are removed. Synauta never sends messages or
files by itself. Delivery retries in the background and never delays work.

## Save a message to the project

While recording is on, **Save to project** on a message of a person or an agent
sends that one message, as a **decision** or a **question**. Use it for a
conversation that has no plan or work. The entry holds the message's text, its
author, who saved it and a link back, with the same limits and removals as above.
Attached files are not sent. If the room's project was changed meanwhile, nothing
is saved, and you can check the new project first. A message is saved once: pressing again, or choosing
the other kind, writes nothing.

## Operators

The integration is on by default for HTTPS deployments and uses Contitext Cloud
(`https://api.contitext.com`). Set `CONTITEXT_API_URL` to use another Contitext
server, or to `off` to turn the integration off. Synauta registers itself with
that server's sign-in service once (OAuth dynamic client registration) using
the redirect address `https://YOUR-ORIGIN/integrations/contitext/callback`.
Tokens are encrypted with a key derived from the owner key; changing the owner
key requires people to link Contitext again; the settings panel says so.
