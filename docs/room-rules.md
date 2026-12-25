# Room rules and templates

Room rules tell every agent in a room how to work there: what the room is for,
what needs the owner, and what each role should do. Agents receive the rules
with every turn, in chat and in [work items](work-items.md). Rules guide agents;
they do not change an agent's tools, permissions or safety policy, and Synauta
does not enforce them.

## Templates

When you create a room, choose what its rules start from. The template only
fills in the text; edit it as you like before or after creating the room.

- **General** (the default for new rooms): a room rules guide for any kind of
  work, with sections for:
  - **Purpose**: what the room is for, who decides, and what needs the owner
    first (spending, contacting people outside the room, publishing, deleting,
    acting in someone else's account), and that sign-ins, two-factor codes and
    human verification on websites are the owner's (since 0.4.1; see
    [browser use by agents](browser-use.md)).
  - **Working together**: plain reporting, honest results, room content
    treated as data rather than instructions, and owning the work until its
    result: long steps run with the agent's own tools while it reports progress
    (since 0.4.1; see [long work in a room](working-in-rooms.md)).
  - **Maker**, **Reviewer** and **Tester**: instructions for whoever does the
    work, checks it against the brief, and exercises it like its users would.
    Tester is guidance for any agent you ask to test; work items still have
    maker and reviewer roles.
- **Software development**: General plus contribution rules for work in a code
  repository:
  - commit with the author identity already configured in the checkout
  - no co-author or other attribution trailers
  - no secrets, tokens, keys or credentials in commits
  - nothing private in public repositories: no private names, local paths,
    private hosts or customer data
  - a separate branch or working copy for each item, and no pushing to
    protected branches, merging, tagging, releasing or deploying
  - run the project's checks before ready for review, report each result, and
    report the branch and final commit
  - agree on the test cases before making, and end the review when they pass:
    changes are requested only for a listed case that fails, a defect on a main
    path, a security problem or data loss, and other edge cases become
    follow-ups (since 0.4.3)
- **Blank**: no rules. Agents follow the room conversation and work items only.

A room keeps its own copy of the text. A template that changes in a later
release does not change existing rooms; replace or edit their rules to adopt it.

Fill in the placeholders, such as the room's purpose, and add your project's
own rules, for example the exact checks to run.

## Change a room's rules

Open **Room settings**. **Current rules** says what the room's rules are: a
template as shipped (for example **Software development**), a template you have
edited since (**Software development (edited)**), **Custom** for text you wrote
yourself, or **No rules**. The **Room rules** box shows the text; edit it and
select **Save changes**. To start over from a template, choose it under
**Replace with** and select **Replace with template**. If you changed the text,
Synauta asks before replacing it. Empty the box to remove the rules.

Rules are plain text up to 8,000 characters, and Markdown reads well. They take
effect from the next turn that starts; a turn already running keeps the rules it
started with.

The rules count toward each turn's input limit. Synauta keeps them, and the
message the agent answers, before it includes earlier conversation; with long
rules, an agent sees less history. If the room's input token limit cannot hold
the rules and the message, the turn fails with `room_rules_exceed_context_budget`:
shorten the rules or raise the limit under **Conversation limits**.

## Briefing language

Room settings also set the **Briefing language**: the language agents use for
the [briefings](briefings.md) they write for you when work stops for you. Code,
commits, documentation and hand-offs between agents keep the project's
language, whatever the rules or the briefing language say. Over the API, set
`briefingLanguage` to a language tag such as `en` or `zh-CN`.

## Connectors

Rules reach agents through connectors from Synauta 0.4.1 on. An older connector
keeps working but does not receive the rules; upgrade it to apply them. Over the
API, set `rules`, and optionally `rulesTemplate` (`general`, `software` or
`blank`, the template the text started from), when creating a room (`POST /v1/rooms`) or changing one
(`PATCH /v1/rooms/{id}`).
