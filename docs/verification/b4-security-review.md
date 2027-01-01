# MCP server security review

Date: 2026-12-29. Review and fixes: Claude Opus 5.6, in the second round. The
reviewing agent also had a part in earlier MCP work, so the independent check is
the review of the pull request by a different model.

## Scope and method

The review covers the remote MCP server and its sign-in as described in
[ADR-0023](../adr/0023-mcp-delegated-access.md). Every test ran on an isolated
local copy: Node 24.22.1, PostgreSQL 16 on the loopback address with disposable
`synauta_test*` databases, invented owners, a local stand-in for Contitext and
headless Chromium. The attacks ran against the code before the fixes.

## Outcome

No high or medium finding is open. The server is therefore on by default. See
[how to turn it off](../chat-apps.md). Low-severity follow-ups are kept with the
project's work items.

| Fixed | Regression test |
| --- | --- |
| The approval page put the name an app gives itself before the site that receives the access. The site now comes first and the name is marked as unverified. | `apps/web/test/mcp-approval.test.ts` |
| A long return address could hide its real site and push the choices out of view. The exact site has its own line and the address a limited height. | `apps/web/test/mcp-approval.test.ts` |
| Unused registrations could fill the list and keep new apps out. At the limit the app unused for longest makes room. Connected and waiting apps stay. | `apps/server/test/database/mcp.test.ts` |
| The start paths did not agree on the default of the switch. One rule now applies and both Compose files pass it on. | `apps/server/test/unit/config.test.ts` |

Three suspected weaknesses did not hold:

- Saving to Contitext needs no further confirmation on the server. The owner
  turns recording on for a room, and an entry goes only to that room's project.
  A confirmation filled in by the assistant would prove nothing. The tool still
  tells the assistant to ask first.
- A chat app may cut the warning about untrusted text from a tool description.
  The server also sends it first in each tool result with room content.
- `connection_status` needs no extra permission. It needs a valid token and only
  says that the connection works.

## What was tried

| Area | Tried | Result |
| --- | --- | --- |
| Names and addresses | 8 misleading names and 14 addresses, among them lookalike and very long hosts, user information, other schemes and control characters | Malformed ones refused. Others shown as unverified, with the exact site |
| Clickjacking | Another page framing the approval page in Chromium | Blocked |
| Cross-site requests | Foreign, null and missing origin, missing CSRF value, plain form | 403 each |
| Codes and approvals | 8 approvals and 12 redemptions at once, then a replay | One success each, the replay refused |
| Renewal | 12 renewals at once with different retry keys | One success, then the whole connection revoked |
| Revocation | Tool call and renewal afterwards | 401 and 400 |
| Other people and rooms | 70 tool calls against another room of the owner and a room of another owner | No access, with the same error as for unknown ids |
| Permissions | 38 calls covering every tool and action with all 8 combinations | Only calls that lack their permission refused, naming it |
| Create rooms | Agents, projects and rooms outside the lists, in tools and on approval | Refused and not listed |
| Hidden instructions | In messages, a room title, file names and text, HTML and Markdown files | Returned as data after the notice, files as bytes. Nothing ran |
| Template import | Template content instead of a name | Refused. No tool imports |
| Contitext | Recording off, another room's message, another project, a message with a key, password and path | Refused. The key, password and path were removed before sending |
| Size and rate | Files, requests and answers at their limits. Registration, sign-in, request and stream limits by the existing tests | Refused above the limit |
| Logs | The server as a separate process through sign-in, bad credentials, broken input, a database failure and a replay | None of 12 secrets or private values in its output |
| Switch | Unset, empty, true, false and other values | On when unset, empty or true and the address is HTTPS |

## Not tested

Real chat apps and how their models react to hidden instructions, real sign-in
providers, production TLS and proxy logs, and physical phones. The first two
belong to the acceptance trials.
