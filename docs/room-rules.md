# Room rules and templates

Room rules tell every agent in a room how to work there: what the room is for,
what needs the owner, and what each role should do. Agents receive the rules
with every turn, in chat and in [work items](work-items.md). Rules guide agents;
they do not change an agent's tools, permissions or safety policy, and Synauta
does not enforce them.

## Templates

Open your account menu and choose **Templates**. **Site** is available to
everyone on this installation. Only the operator can add, edit, import or
archive there. **Mine** is private to you. Choose **Copy to Mine** to make
an independent copy, then **Edit** to change it.

Use **Add template** to give your rules a name and an optional description.
Saving an edit creates a version. Expand **Earlier versions** to read older
text. **Archive** removes a template from new room choices. **Show archived**
lets you read, export or copy it. Archiving cannot be undone.

**Export** downloads the current version as JSON. On another installation,
choose the destination under **Templates**, then use **Import JSON** and
confirm. This adds a new template. Review the file before sharing it on
Site and read its rules before using it with agents.

When creating a room, **Start from** lists active Site and Mine templates.
You can edit the text before saving. If General is archived, the form starts
with **No template**. New installations start with these choices:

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

**Suggested authorization.** A template can also suggest a level and rows for
[what a room may do by itself](work-items.md#what-a-room-may-do-by-itself). Select
**Suggest an authorization level and rows** when you edit it. The suggestion grants
nothing: when you create a room or switch its template, you see the rows and how they
differ from Balanced, and they apply only if you select **Use this suggestion**.
Importing a template or applying a newer version never changes a room's authorization. A
template cannot name targets, commands or exceptions.

These are the installation's starting templates. The database migration adds
them once, including on an existing installation. Upgrades preserve edits and
archives. Each room keeps its own rules until its owner changes them.

Fill in the placeholders, such as the room's purpose, and add your project's
own rules, for example the exact checks to run.

## Change a room's rules

Open **Room settings**. **Current rules** shows the template and version the
room uses, including whether the text was edited, or **Custom** or **No rules**
for rooms without a template. Edit **Rules** and choose **Save changes**.
Emptying the box removes the text. **Save as template** copies the text in
the box, including unsaved edits, to Mine without changing the room.

To switch templates, choose **Replace with**, select **Replace with template**
and save. Synauta asks before replacing edited text.

When a newer version is available, compare the saved room rules (−) with the
new text (+). If you have unsaved changes, save or undo them first. To keep
local edits separately, use **Save as template** before updating. **Apply**
and confirmation replace the room rules immediately, leaving other settings
alone. Cancel to keep the old version. If the room or template changed while
you were reviewing it, reopen settings and review the new comparison.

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
keeps working but does not receive the rules; upgrade it to apply them. See the API below for changing the rules.

## Template API

Use a signed-in browser. The server checks the bootstrap owner's session for
Site changes. With OIDC it also verifies the configured issuer and bootstrap
subject against the workspace mapping. A display name or ordinary workspace
role grants no Site access. Everyone can use Site templates. Only the creator
can access a Mine template, even by id. Assistant tokens cannot call these
routes.

- `GET /v1/templates` returns `canManageSite` and active `templates`. Use
  `?archived=true` for archives. Each entry has `id`, `scope`, `version`,
  `name`, `description`, `rules`, `archived` and the version's `createdAt`.
- `POST /v1/templates` takes `scope` (`mine` or `site`), `name` (1–120
  characters), `description` (up to 500), `rules` (up to 8,000) and optionally
  `suggestedAuthorization` (`level`, `rows`). To save
  a room's rules as a template, send its text here.
- `GET /v1/templates/{id}` returns the latest version. Append `/versions`
  to read all versions, newest first. PATCH the template with its current
  `version`, `name`, `description` and `rules` to append a revision. POST
  `version` to `/archive` to retire it, or `scope` and `name` to `/copy` to
  make an independent copy.
- GET `/v1/templates/{id}/export` downloads JSON containing only `format`
  (`synauta.room-template.v1`), `name`, `description`, `rules` and
  `suggestedAuthorization`, if any. POST the
  file as `application/json` to `/v1/templates/import` to create a new Mine
  template, or add `?scope=site` as operator. Extra fields and invalid data
  return 400. Requests above 65,536 bytes return 413. Review imported
  instructions before using them. Import never changes a room.
- When creating a room, send `rulesTemplate` (the listed id) and
  `rulesTemplateVersion` (the version you saw). Omit `rules` to copy that
  text or send edited text. PATCH the room with `rules` to edit locally,
  a different template and version to switch, or `rulesTemplate: null` to
  unlink. Repeating the same id keeps the current version.
- GET `/v1/rooms/{id}/template-update` returns null when no update is available.
  Otherwise it gives `latest`, `fromVersion`, current room `rules` and a
  `difference` with a one-based starting `line` and the `removed` and `added`
  lines of one replacement. After confirmation, POST the latest `id` and
  `version` plus the preview's `fromVersion` and `rules` to the same URL.
  This replaces local edits. On 409, refresh and review again.
