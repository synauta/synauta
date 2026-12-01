# Agent SDK runtime spike

Historical record: model/SDK execution and passkey/PWA/push assumptions are superseded by [ADR-0008](../adr/0008-external-agent-ownership.md). This record is not current setup guidance or proof of existing-agent integration.
Date: 2026-11-30. Scope: v0.0.1 Foundation.

## Decision

Keep Node.js 24.22.1 LTS. Bun is not validated and is not a production dependency. The two SDKs load and exercise their subprocess protocols on Node. This is a bounded compatibility spike, not acceptance of working provider adapters.

| Component | Pinned version | Offline checks |
| --- | --- | --- |
| Claude Agent SDK | 0.3.332 | Import/types, custom subprocess, initialization handshake, streamed message, result/usage/session id, resume argument, cancellation/child exit |
| Codex TypeScript SDK | 0.172.0 | Import/types, executable override, streamed JSONL, result/usage/thread id, resume arguments, failure propagation, AbortSignal cancellation |

Run `pnpm test:spike` after `pnpm install --frozen-lockfile`. The suite imports the real pinned SDKs and runs synthetic child executables. Each test uses a temporary workspace and a restricted child environment. No live model, API key, logged-in agent CLI, real repository or network connection is required. Fixtures are transport peers, not mocks of the SDK itself. CI repeats the suite on Linux and macOS.

## Observations

Codex wraps a native CLI, accepts an executable override and passes an explicit environment without inheriting the parent's variables. Threads expose `run`, `runStreamed` and `resumeThread`; cancellation accepts an `AbortSignal`.

Claude exposes an async query stream and custom process factory. Version 0.3.332 serializes value flags such as resume as `--resume=<id>`. Its cancellation path closes stdin and allows a grace period before terminating a child. The fixture confirms child exit on cancellation. Real adapters must handle children that ignore EOF and cancellation, enforce a timeout, and record late results.

SDK types compile with strict TypeScript 5.9.3. Third-party declaration checking is skipped; application and test code remain strict. Both vendor packages have evolving APIs, so upgrades require rerunning the spike and adapter acceptance tests.

## Not established by this spike

- Live provider authentication, successful paid inference, real session persistence/resume, provider usage accuracy or rate limits.
- Compatibility of native agent binaries on every supported OS/architecture.
- An enforceable read-only sandbox, restricted MCP access, denial of write attempts, or cancellation of an uncooperative real agent.
- Bun compatibility. No inference is made from Node results.

These are explicit v0.0.4 gates. Until they pass, repository access and agent adapters stay absent. The model-only v0.0.2 milestone does not depend on those gates.

## Primary references

- [Claude Agent SDK TypeScript reference](https://code.claude.com/docs/en/agent-sdk/typescript)
- [Codex SDK source and README](https://github.com/openai/codex/tree/main/sdk/typescript)
- The exact installed package declarations and lockfile, which take precedence over moving documentation for this experiment.
