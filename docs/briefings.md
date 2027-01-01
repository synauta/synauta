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
- **The card in the room and in the Inbox**: the open card shows the briefing
  above the technical detail. A long text is shortened, with **Show full text**.
  Work plans that need you have theirs too.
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
  - a planner's proposal, a maker's proposal to split its item, and a change of
    a running plan, also when it is refused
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
  the turn again, give the role to another agent, or stop it. You can also
  accept work that an earlier turn of this item submitted for review when
  the decision offers that choice.

## Ready answers

A question or a blocker comes with answers you can choose from, so that you rarely
have to type. The card in the room and in the Inbox shows, in this order:

1. The one question that blocks the agent, in one sentence.
2. **Details**, folded: the briefing, the agent's own text, files and links.
3. Steps of the agent's program that nobody answered, if there are any.
4. One to three answers. Each has a short label and, below it, the whole text that
   is sent. One click sends it. **Edit** changes the text first. At most one is
   marked *(recommended)*: that is the agent's advice.
5. **Write something else** opens an empty field for your own words.
6. The other ways out, each with what it leads to.

When you have to do something first, the card lists it in short steps above two
answers: **Done** and **I cannot do this**.

**An answer is text for the agent. It never allows a step of its program.** Only the
card of the open request does, and only you can use it. When a turn ends as blocked
after a step that nobody answered, the card keeps the choices of that step and does
not show the agent's answers. See
[Steps nobody answered](work-items.md#steps-nobody-answered). An answer also does not
replace an action approval, an exception in room settings or the owner's acceptance.

A sign-in is not a question with answers. It has its own card with its own choices,
and no sign-in page, code or personal link may stand in an answer. See
[Signing in an agent's own tools](work-items.md#signing-in-an-agents-own-tools). When
Synauta itself stops an item (a limit, a failed turn, a finish problem), the card has
Synauta's own choices.

### What the agent sends

With the `ready-answers` connector feature, a `question` or `blocked` result needs:

| Field | Rule |
| --- | --- |
| `ask` | the question, one sentence, at most 300 characters |
| `answers` | one to three of `{label, text, recommended}`; a label has at most 60 characters on one line, a text at most 2,000; labels and texts differ; at most one is recommended |
| `steps` | optional: one to six short lines the owner does first. Then there are exactly two answers, labelled "Done" and "I cannot do this" in the briefing language |

All of it is in the briefing language. It may not contain an address with
parameters, credentials, a UUID or another opaque id, or a page inside a sign-in
(`https://login.example.com/magic/...`), and may not ask for a secret in the room.
The public first page of a site, a pull request, a branch and a commit are fine.

A result without usable answers goes back to the agent **in the same turn** with
`answers_invalid` and what to correct, as for a missing briefing. The server checks
again (`409 answers_invalid`, with `problem`).

A connector without the feature needs no answers. If its agent recommends something,
the card offers **Continue as you recommend** and quotes the recommendation it sends.
Otherwise the card has the free text field. A new connector sends no answers to an
older server.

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
- `decision` on a work item: `decisionId`, `question`, and for ready answers `answers`
  (`number`, `label`, `text`, `recommended`, in order) and `steps`.
- `POST /v1/work/{id}/decision` with `{"decision": "answer", "decisionId": ID, "answer": 2}`
  sends answer 2 of that question. The server takes the text from the question that
  waits; `note` cannot be given with it. To send changed text, use `note` instead.
  - `409 decision_closed_or_changed`: the question was answered or replaced. A number
    never reaches a later question.
  - `409 ready_answer_not_found`: the question has no such answer.
- Clients use `readyQuestion(item)` and `answerByNumber(question, number)` of
  `@synauta/contracts`. The command line does, and an MCP server for assistants must
  too: there is no second schema.
- `GET /v1/plans/waiting`: the work plans of the workspace that need you:
  paused, with a proposal or a split to review, with blocked items, or ready to
  accept.
