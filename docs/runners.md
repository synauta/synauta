# Native runners

The v0.0.4 development runner adds Claude Agent SDK and Codex SDK participants to a Synauta room. A runner connects outbound to the server; it needs no inbound port. The server and runner share wire schemas and communicate through HTTP only. This workspace is private: the published npm configuration utility does not install this runner yet.

## Requirements

Use the repository checkout, Node 24.22.1 and pnpm 10.33.2. Run `pnpm install --frozen-lockfile` and `pnpm build`. Native repository agents currently require macOS with a working `sandbox-exec` implementation. Other operating systems fail closed for native agents. Runner-side OpenAI-compatible model participants do not need the repository sandbox.

A native participant needs an explicit local repository binding and provider access. The Claude adapter accepts an API key file and an optional Anthropic-compatible gateway origin. The Codex adapter accepts a local Codex authentication JSON file, or an API key file and optional API base URL. Credentials must be compatible with the chosen model and provider. No owner configuration, plugins or unrelated MCP servers are imported. Credentials are copied into isolated, private SDK session state when necessary.

## Setup

1. In **Runners and agents**, create a runner. Save its one-time credential in a private file. Alternatively, use `pnpm rooms runner create --name "My runner" --credential-out .local/runner-token` with the owner CLI configured.
2. Register a participant against that runner, choosing its adapter and provider model identifier. The model library displays its participant template ID. This ID must match the local configuration.
3. Generate a repository binding UUID with `node -e "console.log(crypto.randomUUID())"`. Map it to a repository path in the private runner configuration. The server receives the binding ID and a display name, never the local path.
4. Start the runner, select its repository binding in a room, and add the registered participant. Use **Collaborative** when agents should invite each other; the room's normal follow-up and budget limits still apply.

Save this configuration outside version control. Replace all example IDs, paths and model identifiers:

```json
{
  "server": "https://synauta.example.com",
  "credentialFile": "./runner-token",
  "stateDirectory": "./runner-state",
  "instances": [
    {
      "id": "11111111-1111-4111-8111-111111111111",
      "adapter": "claude-agent",
      "model": "your-claude-model",
      "apiKeyFile": "./claude-key"
    },
    {
      "id": "22222222-2222-4222-8222-222222222222",
      "adapter": "codex",
      "model": "your-codex-model",
      "authFile": "./codex-auth.json"
    }
  ],
  "repositories": {
    "33333333-3333-4333-8333-333333333333": "../project"
  }
}
```

Set the configuration and credential files to mode `0600`; keep the state directory private. Paths resolve relative to the configuration file. State contains native transcripts and authentication material and must not be committed, backed up publicly or served as static files. One runner process should own each state directory.

```sh
chmod 600 .local/runner.json .local/runner-token .local/claude-key .local/codex-auth.json
pnpm rooms runner --config .local/runner.json
```

The standalone workspace command is `pnpm --filter @synauta/runner start --config /absolute/private/runner.json`. Remote server URLs require HTTPS. Loopback HTTP is allowed for local development. Optional `accessClientIdFile` and `accessClientSecretFile` supply Cloudflare Access service-token headers when a deployment uses Access.

For an OpenAI-compatible model, use adapter `openai-compatible`, `baseUrl` ending in the provider API prefix (usually `/v1`), and `apiKeyFile` when needed. The current runner model adapter accepts text context only. Existing server-side image/file participants remain available. Native agents inspect repository text and produce files; they do not claim image or attachment-input capability in this milestone.

## Repository access

Agents inspect a bounded snapshot of **committed HEAD**, not working-tree edits. Only regular UTF-8 text blobs are exposed; symlinks, submodules, common secret paths, local state and dependency directories are excluded. Limits are 2,000 files, 512 KiB per file and 16 MiB total. Commit intended review material before asking an agent to inspect it. Exclusion rules reduce accidental disclosure; the owner must still choose a repository whose committed content is appropriate for the configured provider.

The tool catalog is fixed: `list_files`, `read_file`, `request_reply` and `publish_file`. There is no repository write, shell, commit, push or unrelated MCP tool. `publish_file` creates a room attachment in isolated output storage; it cannot modify the repository. Runtime enforcement is described in [the enforcement matrix](runner-enforcement.md).

## Recovery and operations

Runner credentials are separate from owner login. Rotation keeps the previous credential valid for two minutes; update the private credential file atomically. The client rereads it for each request. Revocation prevents new access and stops assigned work. The UI reports a runner offline after 45 seconds without heartbeat; work does not silently move to another host.

Claims and terminal results use persisted keys and fencing tokens. A terminal result is saved locally before submission. After a connection loss, the runner resends that result and does not invoke the adapter again. An expired lease becomes interrupted; use explicit Retry if another invocation is desired. Native cursors advance only after an accepted result. Unknown, failed or expired native state is discarded; the next invocation rebuilds from the bounded room context. A repository revision change also starts a new native session. Omission metadata is retained when a long conversation exceeds the context window.

Heartbeat, event and owner-control traffic have separate rate limits. Stop is cooperative and best effort; the server bounds the lease after cancellation. Provider calls may already have incurred charges. Runtime deadlines and context/output limits are enforced, but reported usage is reconciled after the SDK turn. Claude also receives its SDK dollar ceiling. Codex does not report dollar costs here and is shown as unmetered; no exact charge guarantee is implied.

See [v0.0.4 verification](verification/v0.0.4.md) for evidence and remaining release work.
