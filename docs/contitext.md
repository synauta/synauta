# Contitext projects in rooms

[Contitext](https://github.com/contitext/contitext) keeps a project's decisions,
questions and handoffs across agents and conversations. Linking it to Synauta is
optional; nothing about Contitext appears until you link an account.

## Link your account

Open the menu under your name at the foot of the sidebar, then **Contitext → Connect Contitext**. Your browser goes to
Contitext: sign in and select **Allow**. Synauta receives a token with the
`context` scope only, stores it encrypted, and uses it to list projects, read handoffs and record milestones in rooms where recording is on. **Disconnect Contitext** removes the link from
Synauta; revoke the "Synauta" token in your Contitext account to end its access
there as well.

You can choose a **default project for new rooms**. A new room then starts with
that project; you can change it or choose none.

## Choose a project for a room

Open **Room settings → Contitext project**. The room shows the project's latest
handoff under its header. When an agent replies, its instructions name the
project and include the latest handoff Synauta has seen, so an agent with its own
Contitext connection can read and record context in the right project.

Synauta never passes your Contitext token to agents. Agents keep their own Contitext connections and permissions.
The project reference reaches agents through connectors that advertise `contitext-project`.

## What the room records

When recording is on, Synauta sends entries to the exact linked project.
Anyone who can read that project can read the entries. Existing rooms awaiting
a choice send nothing. Choosing a new project enables recording by default.

- An ended plan gets one handoff. Its items get no separate handoffs. Standalone
  work gets a handoff when accepted or stopped. A stop can include a reason.
- Answers, scope changes, requests for changes with a note and accepted
  exceptions become decisions. Routine approvals, reviews and retries stay out.
- Days end at **00:00 UTC**. A room gets one checkpoint for the day if a plan
  still open then had an item accepted or began waiting for the owner that day.
  A continuing wait alone does not generate another checkpoint.

Synauta uses saved results and briefings. It never copies a conversation or
attachments automatically. Saving a message explicitly sends only its selected
text, with attribution and a link back. Delivery retries in the background.

## Operators

The integration is on by default for HTTPS deployments and uses Contitext Cloud
(`https://api.contitext.com`). Set `CONTITEXT_API_URL` to use another Contitext
server, or to `off` to turn the integration off. Synauta registers itself with
that server's sign-in service once (OAuth dynamic client registration) using
the redirect address `https://YOUR-ORIGIN/integrations/contitext/callback`.
Tokens are encrypted with a key derived from the owner key; changing the owner
key requires people to link Contitext again; the settings panel says so.
