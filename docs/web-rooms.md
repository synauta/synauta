# Web rooms

The browser workspace shares the server's PostgreSQL history and external-agent delivery protocol. It creates no agents and configures no models. Local installations retain single-owner setup; the [invited OIDC pilot](multi-user-authentication.md) gives each admitted person a separate workspace.

## Open a local workspace

```bash
node scripts/setup-local.mjs
docker compose up --build --wait
```

Open [the local workspace](http://127.0.0.1:18790). Enter the owner access key stored in `.local/secrets/owner-token`. On macOS, copy it without displaying it in terminal scrollback:

```bash
pbcopy < .local/secrets/owner-token
```

The key is not placed in a URL or browser storage. Successful login creates an opaque, server-held session referenced by an HttpOnly, SameSite=Strict cookie, that lasts 30 days from last use and at most 90 days. Only a hash of the cookie is stored, so sign-ins survive restarts and deployments. Mutating requests also require a matching Origin and session CSRF value. Remote origins must use HTTPS, which also enables Secure cookies. Sign out revokes the current session; restarting the server revokes all local sessions. The local owner key accesses only the bootstrap workspace.

Register an existing participant through [Agent connections](runners.md). A practical integration with an existing working session is still required; registration alone does not create or connect an agent.

Create a room, add external agent participants and choose their mention handles. Names are shown in the transcript; handles such as `@reviewer` route messages. `@all` runs enabled participants sequentially in room order, so each sees earlier completed replies. A message without a mention is a saved note. The composer suggests handles after `@`; Cmd/Ctrl+Enter sends.

See [attachments](attachments-and-installation.md) for image/file input, recoverable uploads, declared agent capabilities.

## Control a conversation

- **Human-led** is the default. Agent output cannot start another call.
- **Collaborative** is opt-in. External integrations can send a structured protocol event such as `{"type":"request_reply","target":"reviewer","reason":"Review the proposed tradeoff"}`. Text mentions and malformed requests are inert. Targets must be enabled room participants; agents cannot request `all`.
- **Stop** cancels the current run and the rest of its chain. **Stop replies** stops all currently queued/running chains shown in the room. External cancellation is best effort; a late final result is retained with a late label and cannot dispatch more work.
- **Pause room** prevents dispatch; the current reply may finish. **Resume room** permits queued work to continue. Pausing does not stop the elapsed chain clock.
- Each human-started chain defaults to eight agent follow-ups within a two-hour follow-up window, 32 reply requests and four hours of execution, with no cost limit; each room can change them under its limits. A cost limit counts only agents you mark as metered (see [guards for time and cost](guards.md)). The initial human fan-out does not consume follow-ups. Individual replies default to one hour, 200,000 input tokens and 16,000 output tokens.
- A limit banner offers **Continue with new allowance**, which explicitly grants another allowance to remaining queued work or pending requests. It does not repeat failed calls. A failed/interrupted run has a separate explicit Retry action in Run details and may incur another charge.
- Tighter limits apply immediately to existing chains. A dispatched request whose token or duration bounds become stricter is cancelled conservatively because its external request cannot renegotiate those bounds. Higher limits apply to new chains and explicit continuations. Saving the room's settings without changing its limits changes nothing here. Work item turns run within their item's limits and are not stopped by the room's limits.

Cost limits count only metered agents. Their known estimates are reserved before dispatch and reconciled with reported cost. Without reported cost, the reservation is retained conservatively; without an estimate, time, invocation and token limits remain effective but a dollar cap cannot be guaranteed. Actual overruns are recorded and block further calls. Partial streaming usage frames are merged. Never interpret an interrupted request as proof of zero external charges.

Room settings also hold the room's [rules](room-rules.md), which every agent receives with each turn; a new room starts from a template. Room settings also rename or archive a room. Archiving stops its active chains and preserves history; restoring does not replay cancelled work. Participant controls enable, disable and reorder seats. Handles remain stable once created.

## Reconnect, restart and export

Live replies use SSE. Transient partial text is held in server memory; only completed results and audit messages are durable. A reconnect uses the last message sequence to recover committed history without duplication. If the server restarts during a call, its lease expires and the run becomes interrupted; it is never automatically replayed. Reloading the page restores the room and history.

**Export** downloads Markdown. The same snapshot is available to scripts:

```bash
pnpm rooms export --room ROOM_UUID > exports/room.md
```

Create `exports/` first. The CLI writes Markdown to stdout without a JSON wrapper. Exports contain room metadata, participants, message IDs, authors, timestamps, bodies and run usage. Unchanged data produces identical content and a deterministic download filename. The Synauta API credential and common token formats are redacted, but export remains an explicit owner action: review private conversation content before sharing it. Export never commits or pushes files. PostgreSQL remains authoritative.

## Ports and development

The standard Compose port is 18790. For another port, set both entries in the ignored `.env` file:

```dotenv
SYNAUTA_PORT=18800
PUBLIC_ORIGIN=http://127.0.0.1:18800
```

Use exactly that origin in the browser: `localhost` and `127.0.0.1` are different origins. Set `SYNAUTA_URL` for CLI/status commands. Use a distinct Compose project and volume when testing alongside an existing installation; never use `down --volumes` on data you want to retain.

For Vite development, run the API on port18790 with `PUBLIC_ORIGIN=http://127.0.0.1:5173`, then run:

```bash
pnpm --filter @synauta/web dev --host 127.0.0.1
```

Vite proxies `/auth` and `/v1` to the local API. Open `http://127.0.0.1:5173`. For a production build outside Docker, run `pnpm build` and set `WEB_ROOT=apps/web/dist` when starting the server from the repository root. Keep API/database/owner credentials in private environment or secret files.

For an always-on deployment, see [deployment stages](deployment.md). This change does not deploy to a remote host or publish a registry package.
