# Model rooms quickstart (v0.0.2)

This milestone is a local, single-owner CLI experience. It invokes text models through an OpenAI-compatible Chat Completions endpoint. It does not use the Claude/Codex native sessions or tools and does not have a web UI. Calls may incur provider charges. Only configure providers and models you are authorized to use.

## Start and configure

Use Node 24.22.1, pnpm 10.33.2 and Docker Compose:

```bash
pnpm install --frozen-lockfile
pnpm build
node scripts/setup-local.mjs
```

Edit the ignored `.local/providers/providers.json`. For example:

```json
{
  "gateway": {
    "baseUrl": "https://gateway.example.invalid/v1",
    "apiKeyFile": "gateway.key",
    "tokenParameter": "max_tokens"
  }
}
```

Place the actual key in `.local/providers/gateway.key` using a local editor or secret-management tool. Set its permissions to `0600`. Never paste it into a command argument, a public issue, a model prompt or a tracked file. `apiKeyFile` is relative to the provider file. Omit it only for a deliberately unauthenticated local provider. `baseUrl` cannot contain credentials, query strings or fragments. An internal HTTP gateway outside loopback requires an explicit `"allowHttp": true` decision in this private file; prefer HTTPS or a local tunnel. Redirects are never followed with credentials.

Use `"tokenParameter": "max_completion_tokens"` if the chosen provider/model requires that field. Model identifiers are provider-specific; enter the exact identifiers offered by your gateway. Provider configuration is loaded on startup, so restart the server after changing it. The reference Compose stack mounts this private directory read-only, and no provider files enter the image.

```bash
docker compose up --build --wait
pnpm rooms status
pnpm rooms providers
```

An empty provider file starts successfully but permits no model registration. The owner token remains in `.local/secrets/owner-token`. CLI requests use it without printing it. For a custom server address set `SYNAUTA_URL`; for another token file set `SYNAUTA_OWNER_TOKEN_FILE`. The CLI accepts HTTPS, or HTTP on loopback for local/tunneled access.

## Register models and create a room

Replace the model names with real gateway model IDs. Commands return JSON IDs to use in the following commands.

```bash
pnpm rooms model add --name Analyst --provider gateway --model model-a
pnpm rooms model add --name Reviewer --provider gateway --model model-b
pnpm rooms model list
pnpm rooms room create --title "First design discussion"
pnpm rooms room list

pnpm rooms participant add --room ROOM_ID --model FIRST_MODEL_ID --handle analyst --name Analyst --position 0
pnpm rooms participant add --room ROOM_ID --model SECOND_MODEL_ID --handle reviewer --name Reviewer --position 1
pnpm rooms participant list --room ROOM_ID
```

All seats are models in this milestone. A room supports at most 16 seats. Handles are lowercase, unique in a room, and cannot be `all`. Seats with the same numeric position sort by handle. The enabled participant list is snapshotted when a human turn is accepted.

## Talk and inspect

```bash
pnpm rooms say --room ROOM_ID --text "A plain note: this must trigger no model."
pnpm rooms say --room ROOM_ID --text "@analyst Propose a simple approach."
pnpm rooms say --room ROOM_ID --text "@reviewer Review the analyst's proposal."
pnpm rooms say --room ROOM_ID --text "@all What should we change next?"
pnpm rooms history --room ROOM_ID
pnpm rooms runs --room ROOM_ID
```

Plain messages are saved without dispatch. Mentions select models in mention order with duplicates removed. `@all` expands enabled seats in room order; each invocation sees preceding completed replies. Unknown/disabled handles reject the whole submission. Generated mentions and JSON reply requests are transcript content only in human-only mode.

`say` waits for its runs and returns their status plus history. Use `--no-wait` to return immediately. JSON is written to stdout; the request key is written to stderr. If a network response is lost, repeat the exact message with `--request-id ORIGINAL_KEY`. The same key with different text is a conflict. The client never automatically resends a mutation. A CLI wait timeout does not stop server work; inspect runs before retrying.

History is paginated (`--after SEQ --limit N`); `nextAfterSeq` and `hasMore` identify the next page. Messages have immutable IDs and monotonic room sequence numbers. Text is never used to order them. An application restart preserves history and queued work.

## Failure and recovery

Runs are persisted before invocation. At most one run in a room can be `running`, enforced by both transactions and a database index. Different rooms can run independently, with four model calls active per server process. Multiple server processes do not duplicate claims for one room.

Active runs renew a bounded database lease. A lost lease becomes `interrupted`, meaning its outcome is unknown. It is never automatically replayed. Failure or interruption cancels queued siblings in that human turn, preventing further calls based on an incomplete turn. A late result is stored as late, retains the interrupted status and triggers nothing. Identical finalization and stale fencing tokens cannot append a second reply.

To explicitly authorize another invocation after checking the original run:

```bash
pnpm rooms retry --run RUN_ID --request-id NEW_RETRY_KEY
```

Retry creates a new run/chain with a reference to the original. It retries only that participant, not cancelled siblings. Repeating the retry key returns the same new run. Exactly-once external billing or execution is not promised: an interrupted provider request may already have been processed.

Runs have a default 600-second deadline and a default requested output limit of 16,000 tokens. The API permits lower limits at room creation. Reported token overruns stop the rest of that turn; they cannot undo charges already incurred. Usage without monetary cost is marked unmetered. v0.0.3 adds estimated dollar allowances, chain controls and interactive Stop/Pause; see [Web rooms](web-rooms.md). Provider-side spend limits remain useful because cancellation and estimates cannot undo charges already incurred.

## Shared context and known limits

Text models are stateless adapters. Each run receives a bounded snapshot from its own room, including the human trigger and preceding participant replies. The exact snapshot and context range are persisted with the run; no session is reused across rooms.

For long rooms, the builder uses the latest 128 messages plus the trigger, a conservative byte budget and a versioned excerpt index identifying omitted history. Excerpts include source IDs, sequence numbers and authors, but are incomplete and are never presented as a comprehensive semantic summary. Full messages remain available through the authenticated history API. This first extractive strategy can lose earlier context or unresolved questions; start a focused room when that matters. A trigger too large for the chosen budget fails visibly before inference. Model-specific tokenization and richer summary generation are later improvements, not claims made by this milestone.

Models have no repository or history tools. v0.0.3 adds browser streaming, Collaborative mode and room editing controls. Semantic summary evaluation, native agents and enforced repository access remain later work. Existing npm/PyPI alphas still install the legacy configuration utility, so use this checkout's `pnpm rooms` command for testing.
