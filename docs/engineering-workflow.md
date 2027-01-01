# Project origin and engineering workflow

## The problem behind Synauta

Jessy Wang's product-development process involves discussing the same questions
with multiple AI systems, comparing their proposals and asking other agents to
review the implementation. Moving those questions and findings between separate
interfaces and agent environments, while working on several projects, made the
maintainer the coordination bottleneck.

Synauta grew from that workflow: bring existing agents into a shared space to
discuss, coordinate and advance work, while preserving their own capabilities
and permissions. It is an early open-source project. The connected harnesses
continue to control execution. [Contitext](https://github.com/contitext/contitext)
addresses the complementary need to preserve project decisions and handoffs
across sessions and machines.

## Product and engineering responsibilities

Jessy leads product direction, architecture and AI-assisted engineering:

1. Start with ideas, market research, product direction and distinguishing value,
   then evaluate architecture and the technology stack.
2. Discuss the same questions with one to three AI systems. Compare their views,
   add the maintainer's own analysis and questions, and seek further critique,
   typically over two or three rounds.
3. Direct implementation against the resulting scope and specification.
4. Use different AI systems to review code and check the result against the
   specification and requirements. Evaluate findings and direct corrections.

The [contribution process](../CONTRIBUTING.md) requires a different-model review
for each PR, recorded findings and the relevant verification checks. The
maintainer makes the product and architectural tradeoffs; review records should
state what was checked and what remains unresolved.

## Recorded product boundaries

[ADR-0008](adr/0008-external-agent-ownership.md) records the change to external
agent ownership. [ADR-0009](adr/0009-agent-identity-and-room-context.md) clarifies
that retaining an existing agent does not require importing an existing chat.
These are the existing decision records, including their corrections and scope.

The [documentation index](README.md) links current specifications, release
evidence and historical records. Release validation describes specific behavior
and integration limits; it does not establish broad production adoption.
