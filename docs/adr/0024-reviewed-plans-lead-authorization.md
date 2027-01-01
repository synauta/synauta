# ADR-0024: Reviewed plans, a lead for the work, and one authorization table

Status: Approved by the owner on 2026-12-29 and implemented on `next` for
[v0.4.6](../specs/v0.4.6-plan.md), released on 2027-01-01. What was tested and what is open
is in the [acceptance record](../verification/v0.4.6-acceptance.md).

Supersedes what [ADR-0020](0020-room-decision-model.md) says about the lead. The rest of
ADR-0020 stays.

## Context

ADR-0020 kept the lead experimental and off, because an agent at the centre of a plan can
stop the plan. Running real plans showed two gaps that rules alone do not close. Nobody
reviews the plan itself, so its mistakes reach every item. When work stops for a reason
that no rule covers, someone outside the room has to notice and act.

One agent that both plans and leads would review its own thinking. A lead that may change
the plan has the same problem.

## Decision

- **A plan is work.** It has a maker and a different reviewer. So has every change to its
  items, briefs, criteria and dependencies. The owner confirms the goal before the start.
- **The lead runs the work and does not own the plan.** It assigns, unblocks and asks for
  plan changes. It cannot change or review the plan, or accept work.
- **The lead does not hold the plan.** Rules come first, the lead is woken only when they
  do not settle something, and unrelated work goes on meanwhile. The server keeps all
  state, so a lead can be replaced and a plan can run without one.
- **The server classifies changes** by the fields they touch. A change to the goal is
  always the owner's.
- **One table says what is automatic, what asks and what is not allowed.** It replaces the
  separate delegation settings. Only the owner can loosen it. Templates can suggest
  settings but grant nothing.
- **Synauta says what it cannot enforce.** An agent that uses its own account and tools is
  outside Synauta's control ([ADR-0008](0008-external-agent-ownership.md)). The table
  marks those rows, and the service's own protection has to cover them.

## Consequences

- Every plan costs at least one more turn. Single work items need no plan.
- A lead needs at least three agents that can take work. Smaller rooms use rules, and the
  owner decides the rest.
- Integration is an ordinary finish or an ordinary item, as ADR-0020 proposed, not the
  lead's task.
- Existing rooms are translated to the table without loosening what they allow.
- Approval by someone other than the owner waits for rooms shared by several people.
