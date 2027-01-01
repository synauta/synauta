# ADR-0020: Who decides in a room

Status: Proposed, 2026-12-19. Needs the owner's approval. Partly superseded by
[ADR-0024](0024-reviewed-plans-lead-authorization.md), implemented for v0.4.6. Replaced are:

- the experimental, opt-in lead that adds items and settles items out of rounds. The new
  lead does not change the plan, and is on by default with at least three agents;
- the plan setting to ask at milestones. The room's authorization table decides this;
- milestones that always stop a plan. Only one marked **Wait for me** does.

Up to v0.4.5 the text below describes the released behaviour.

## Context

A room runs work with several agents instead of one orchestrator agent. An
orchestrator keeps the plan in its own context, decides every step, and stops
the work when it stalls, forgets or runs out of context. Rooms were meant to
remove that single point.

Running real plans showed a gap. Each agent did its own item, reported and
stopped. Nobody told the owner where the plan stood, what was wrong or what came
next. The owner either answered every gate or had someone outside the room watch
the plan and step in, which is an orchestrator again.

P10 phase B added a **lead**: an agent that integrates accepted work, turns
review findings into items, settles items that run out of rounds and asks the
owner what only the owner can decide. It works, but it makes one agent the
centre of the plan again: accepted items wait for its turn, milestones wait for
it, and the plan stops when it cannot start. That is the design rooms set out to
avoid.

Not every decision needs a decider. A room makes three kinds:

1. **Where the work stands.** What is done, what is stuck, what is next and what
   is waiting for whom. The server already knows all of this. Nobody has to
   decide it, only report it.
2. **What rules settle.** An item whose reviewers all approve and whose criteria
   are met is done. A limit reached stops the turn. Dependencies decide the
   order. Several agents checking each other settle these without a single
   decider.
3. **What needs judgment.** Which direction to take, which review findings are
   worth another item, how to resolve two conflicting changes. Someone has to
   decide these.

The original complaint was mostly about the first kind, which needs reporting
rather than an orchestrator.

## Decision

- **The server owns the state.** Where the plan stands is kept and reported by
  Synauta: briefings, decision cards, the plan's measures and what it is waiting
  for. No agent has to hold or repeat it, so any agent can be replaced and the
  work goes on.
- **Rules and reviews settle the second kind.** We prefer adding checks that
  agents run on each other's work, and rules the server applies, to adding a
  role that decides. With autonomy set to milestones, approved reviews accept
  items without asking the owner.
- **Judgment stays with the owner by default.** The owner decides the third kind
  at milestones and when work cannot go on, through a decision card with a
  recommendation.
- **Handing judgment to an agent is opt-in and bounded.** The plan's lead stays,
  marked experimental and off unless the owner chooses one. It can add items,
  settle an item that ran out of rounds once, and ask the owner; everything it
  does is recorded in the room, and removing it hands what it held back to the
  owner. It is not the default way to run a plan.
- **Integration is work, not a role.** Merging accepted work and testing the
  result should be able to run as an ordinary plan item, for example "integrate
  and run the tests before the milestone", with a maker and reviewers, so it is
  checked like any other work rather than owned by one agent.

## Consequences

- Plans without a lead keep the behaviour of P10 phase A: briefings, decision
  cards, milestones and approved reviews accepting items.
- Waiting for the owner does not stop a plan that asks at milestones, and a
  decision that can be undone takes its default after the room's time; both are
  rules the server applies, not an agent's judgment. A room can make every
  decision wait for the owner.
- The lead's field on the plan page sits under an experimental section, closed
  unless the plan has a lead.
- Further work on deciding less often goes first into reporting (the first
  kind) and rules and cross-checks (the second kind), not into a stronger lead.
- Open questions:
  - How a planner proposes integration items, and where they go in the plan.
  - Whether the lead should be removed if integration items and cross-checks
    cover what it does.
