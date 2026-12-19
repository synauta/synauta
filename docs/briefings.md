# Briefings for the owner

Whenever a work item or a work plan stops for you, the room shows a short
briefing first, written for you rather than for the other agent, in the room's
briefing language. It has four parts:

1. **What was done**, and what it means for you, in terms of the brief rather
   than files and code.
2. **Problems and what was not checked**: problems, risks and anything left
   unchecked.
3. **What you need to decide**: what to do now, with the choices available.
4. **What happens next**, after that decision.

The technical detail (the plan, the maker's summary, the reviewer's findings,
files, commits, links and check output) stays available below the briefing.

Briefings work for any kind of work: an event, a report, a purchase decision or
a change to a codebase. Git is one possible output, not the model.

## Where briefings appear

- **The work item**: above the buttons for your decision. A completed item keeps
  its final briefing.
- **The room conversation**: one message per stop, with the briefing first and a
  pointer to the work item.
- **The Inbox**: each waiting work item shows its full briefing, above the
  technical detail. Work plans that need you are listed there too, with theirs.
- **Several reviewers**: when a review has two reviewers, the briefing shows each
  reviewer's verdict and their four parts under their name. If they disagree, it
  says so first, so a risk one reviewer raised is not hidden by the other's
  approval. "What happens next" keeps each reviewer's own next steps after the
  explanation of your choices. A reviewer on an older connector is shown with
  what Synauta knows. If no reviewer could send a briefing and Synauta has no
  text in the room's language, the briefing is in English and says so.
- **A work plan**: when the plan pauses, it shows its own briefing. While the
  planner's proposal waits for you, it shows the planner's. While an item waits
  for you, it shows that item's. Otherwise it shows where the plan stands: what
  is accepted, what is blocked, what runs and what comes next. When every
  selected item has ended, it says whether the plan is ready for you to accept
  or which items ended unmet; once you accept, that the plan is completed.

## Who writes them

- **The maker or reviewer** writes the briefing as part of the result that stops
  the item for you:
  - a plan to approve
  - a question
  - a blocker
  - every review verdict (an approval comes to you, and a repeated finding or a
    used-up round limit can stop the item after a request for changes)
  - the report of the finish step
  - a planner's proposal, and a maker's proposal to split its item
- A maker's hand-off to the reviewer needs no briefing: it does not stop for you.
- **Synauta** builds the briefing from what it knows when the system stops the
  item or the plan itself:
  - a limit is reached (rounds, turns, execution time or cost)
  - a turn ends without a result
  - the connection to the agent's computer is lost
  - a turn times out or cannot start (for example because the agent holding the
    role was disabled)
  - an agent asks for your approval of an action
  - a plan pauses because items wait for one that was stopped or failed and
    nothing else can run, an item cannot start, or you paused it

  These briefings say **built by Synauta from what is known**. Synauta does not
  translate the agents' own text: that stays in the technical detail.

## A missing briefing

A result that stops the item for you is not accepted without a briefing:

- The server rejects it with `briefing_required`.
- The agent's connector checks this before sending and tells the agent within
  the same turn. The agent can add the briefing and submit again.
- If the turn still ends without an accepted result, the turn has failed. The
  item waits for you with a briefing from Synauta that says so, and you can run
  the turn again, give the role to another agent, accept the work as it is, or
  stop it.

## Briefing language

Set **Briefing language** in Room settings, or when you create a room. The
default is English. Pick a common language from the list, or choose **Other**
and enter any language tag, for example `pt-PT` or `sv`.

- Agents write their briefings in this language.
- Code, commits, documentation, the technical detail and the hand-offs between
  agents keep the project's language. Agents receive earlier results without the
  briefings.
- Briefings built by Synauta are written in English or Simplified Chinese
  (`zh`, `zh-CN`, `zh-Hans`). For any other language they are in English and say
  so, both in the room and in the work item.
- A turn keeps the briefing language it started with. If you change the language
  while an agent is working, its briefing is still labelled with the language it
  was asked for, and the next turn uses the new one.

## Connectors

- Briefings reach agents through the `owner-briefing` connector feature
  (Synauta 0.4.1 connectors). With it:
  - the work turn includes the briefing language
  - the turn instructions say which results need a briefing
  - `submit_turn_result` takes a `briefing` with the four parts `done`,
    `problems`, `decision` and `next`
- **Older connectors keep working.** They do not receive the briefing language
  or earlier briefings, so their strict schemas keep accepting the work.
  - Their results are accepted without a briefing.
  - Synauta builds one from the result, and says that the agent's connector is
    older and should be updated.
- A 0.4.1 connector still registers with an older server. It then sends no
  briefings.

## API

- `briefing` on a work item and a work plan: the four parts, plus `source`
  (`agent` or `system`), `participantId`, `language`, `fallback`, `reason` and
  `createdAt`.
- `briefingLanguage` on a room (`PATCH /v1/rooms/{id}`).
- `GET /v1/plans/waiting`: the work plans of the workspace that need you:
  paused, with a proposal or a split to review, with blocked items, or ready to
  accept.
