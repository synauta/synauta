# ADR-0001: Language and runtime

Status: Accepted, 2026-11-30.

All new v0.x components use TypeScript in strict mode and pnpm workspaces. Node.js LTS is the production runtime unless a compatibility spike demonstrates full Bun compatibility with both agent SDKs. No Go implementation is introduced without evidence and a new approved ADR.

The Foundation pins Node 24.22.1 and pnpm 10.33.2. TypeScript 5.9.3 satisfies the ESLint TypeScript parser's supported range; the latest TypeScript major is not adopted ahead of tool compatibility. Direct dependencies and container base images are pinned, and the pnpm lockfile is committed.

The [SDK spike](../spikes/sdk-runtime.md) establishes offline Node transport compatibility. Bun has not been validated, so the default Node decision remains in force. Live provider and operating-system sandbox acceptance belongs to v0.0.4. The previously published Python/JavaScript configuration CLI is retained as legacy code, not extended into the Rooms architecture.
