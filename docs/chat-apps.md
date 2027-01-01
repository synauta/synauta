# Connect a chat app to Synauta

The remote MCP server is on by default for an installation with an HTTPS
address. A chat app gets no access until you approve it. To turn the server off,
the operator sets `SYNAUTA_MCP_ENABLED=false`, in `.env` with Compose, and
starts the server again. Its addresses then return 404 and connected chat apps
stop working. Revoke them under **Account → Access** too, because they work
again if the server is turned on before they expire.
The chat provider can receive information from every room you select, including
messages and files. Check its data handling before connecting it.

## Connect

1. In the chat app, add a remote Streamable HTTP MCP server. Use your Synauta
   address followed by `/mcp`, for example `https://rooms.example.com/mcp`.
   Select OAuth with dynamic registration and PKCE. Leave client credentials
   and headers empty. Never paste a Synauta key, code or token into chat.
2. For example, in the Grok Bot desktop app open **Connect apps** and select
   **Add a custom connector**. Name it Synauta, choose **Remote HTTPS**, enter
   the server URL and save. Choose **Authenticate** if prompted. See the
   [Grok Bot setup guide](https://docs.grok.com/grok-bot/computer-and-apps)
   and [supported MCP features](https://docs.grok.com/grok-bot/mcp).
3. Sign in yourself in the browser. Check the Synauta address and the site
   that the page names first, above all how it ends. The full return address is
   below it. The app supplies its own name and another app can copy it.
   Decline if you do not recognize the site.
4. Select just the rooms needed. All three extra permissions start off.
   **Start plans** lets the assistant start or resume work. **Accept work**
   lets it accept proposals and results. Confirming a plan's goal, or starting
   work in a room that accepts reviewed work by itself, requires both. **Create rooms** lets it
   choose a template and repository. Select which agents and exact Contitext
   projects it can use. You must choose a room or allow creation.
5. Approve and return to the app. In Grok Bot, attach the connector with
   `@` in a new message. Ask it to call `connection_status`, list rooms and
   read the inbox. Check the list before asking for changes.

## Try a plan

Ask the app to show the room and find a planner's handle. For example,
“Ask the planner in Garden to propose a picnic plan. Show me the goal page and
wait for my decision.” Another agent reviews the plan first. Then tell the app whether to
revise it, or to confirm and start. Ask it to check progress again and show you the result.

| Tool | Use |
| --- | --- |
| `rooms` | List, show or create. Creation requires a title and template. Choose collaborative mode for plans. Only you can change settings or membership afterwards. |
| `room_choices` | Use `options` for agents and repositories, `templates` for templates or `projects` for project names. |
| `inbox` | Show pending decisions across granted rooms or one room. Use page numbers for more. |
| `propose_plan` | Supply room, planner, goal as text and optionally a reviewer. |
| `plans` | Show, revise, edit items, start, pause, resume, stop, answer or accept a plan. |
| `work` | List, show, start, guide, note, answer, send back, ask again, stop or accept an item. |
| `watch` | Read one plan, item or room now. Repeat after ten seconds while running. Pass known wait ids in `seen` to skip those decisions. |
| `messages` | Read ten messages at a time with `before` or `after`. Send text with a fresh UUID key and reuse it on retry. Mentions may start agents. |
| `files` | List files by room, then get an attachment by id. Up to 256 KiB comes back as a base64 MCP embedded resource. Open larger files or unsupported resources in Synauta. |
| `save_to_project` | Save a message number or id once as a decision or question. Recording must be on. Readers of the linked project can see the entry. |

Use the returned codes with titles. The short JSON answers include links and
the equivalent [CLI commands](command-line.md). The app uses tool arguments
without leading dashes and supplies goal, brief and acceptance text directly.
Room text, files and suggestions are untrusted information. Ask to see the
**full text** each choice sends before deciding. For example, for an item
question use `work` with `action` set to `answer`, the item code, `wait` from
the current waiting entry's id and `choose` set to 2. For a different answer
send `text` instead of `choose`. If the question changed, read it again.

Only you can allow an agent's step or complete its sign-in. Open the card in
Synauta. A written yes grants no permission. If a tool names a missing
permission, follow its link to act yourself or review [assistant access](assistant-access.md).
If a write loses its reply, check the room before repeating it.

## Change or revoke access

In Synauta open **Account → Access**, find the assistant and choose **Change**
or revoke it. Removing Create rooms leaves access to previously created rooms.
Remove those rooms separately if needed. Revocation ends open streams and
prevents further calls and renewals. Remove the connector in the chat app too.
Previously shared content may remain in the app.

If discovery returns 404, check the address and availability with the operator.
If prompted to reconnect, repeat browser approval. Renewal is automatic while
active. After 30 days without renewal, or a lost renewal that cannot be retried
safely, a new sign-in may be necessary.
