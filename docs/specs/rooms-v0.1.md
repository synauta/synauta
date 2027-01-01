# Synauta v0.1 specification: Rooms

This current specification incorporates the owner's 2026-12-01 scope correction in [ADR-0008](../adr/0008-external-agent-ownership.md), with agent identity and fresh room conversations clarified by [ADR-0009](../adr/0009-agent-identity-and-room-context.md). Earlier model/SDK execution and mobile-special-feature plans are superseded. Synauta is the product; Rooms is a feature.

## Purpose and ownership

People and their existing agents discuss work in shared rooms. Every agent keeps its own LLM, harness, tools, credentials, safety policy, billing and work permissions. Synauta does not provision replacement agents, call inference APIs directly, collect external authentication, or replace their work environments. Agents may start fresh conversations for a room; prior chat history is not required. Contitext may provide project continuity. An agent without repository access can still chat. Whether it can carry out a development task depends on permissions in its own system.

## Public product

- Persistent rooms, participants, ordered messages and attachments; PostgreSQL is authoritative for operational state.
- Human-led replies by explicit handle or `@all`; deterministic room order and shared completed history.
- Opt-in collaborative discussion through structured requests for another participant; bounded follow-ups and delivery duration.
- Pause, resume, Stop and explicit retry. Network loss never silently creates another agent or repeats work.
- Existing-agent connection protocol with authentication, heartbeats, leases, fencing, replay protection and declared capabilities.
- Responsive browser UI, GitHub owner login or explicitly configured owner-key login, CSRF protection and authenticated API/export.
- Deterministic Markdown export without automatic Git commits or pushes.
- Configurable local attachment storage and backup tooling. No S3 service is required.

Not included: agent creation/hosting, provider gateway setup, Synauta-owned model/SDK execution, external secret discovery, repository sandboxes imposed by Synauta, passkeys, installable PWA or Web Push. The normal mobile browser remains supported.

## Conversation behavior

A message without a mention is recorded without requesting an agent reply. `@all` requests enabled participants in room order. Each delivered request includes bounded shared history through the previous committed reply. Quoted content and attachments are untrusted data, never permission grants.

Human-led mode ignores agent invitations. Collaborative mode accepts explicit `request_reply` protocol events targeting a single enabled participant. Generated text mentions alone are inert. Follow-up, reply-count and elapsed-time limits constrain Synauta's delivery; any reported external cost is informational and may be unknown. A cost allowance cannot control an external provider account.

Stop cancels the current delivery and pending chain requests and signals the connected integration. The agent's harness controls its actual cancellation. Late results are labelled and cannot continue a chain. Lost leases become interrupted with no automatic replay. A user may explicitly retry or continue a paused allowance.

## External integration boundary

The server and transport share schemas, not execution implementations. A user-operated connection supplies participant IDs, reports capabilities, receives room messages and returns explicitly shared results. It does not need a repository, tools or new model credentials. Session references are opaque references to state owned by the external harness.

The development ACP client connects user-selected harness commands and has passed a bounded real Codex/Claude Code room check. Preserve each harness's capabilities and permissions, and permit a fresh room conversation. Old-chat attachment is not an integration prerequisite. Setup and current limits are documented in [the ACP guide](../acp.md); deployment trial and owner acceptance remain separate from implementation checks.

## Data and deployment

Keep source, generic configuration templates, synthetic tests, API schemas and public documentation in the public repository. Keep real hostnames, host paths and operational procedures in private deployment configuration. Keep credentials, private conversations, database dumps and attachment bytes out of both repositories.

Single-owner hosting uses the same public artifact. TLS, owner login, isolated database storage and consistent backups are operator responsibilities. Backup destination and scheduling are configurable. Hosting-specific NAS folders or credentials are not public product defaults.

Upgrades must preserve historical messages, files and audit authors. Retired model/SDK registrations remain inert and cannot be re-enabled, queued or retried. Old mobile subscriptions are removed; the retirement worker unregisters previous browser workers without asking for permissions. Existing GitHub or owner-key login must be available before upgrade.

## v0.1 acceptance

1. Room persistence, authenticated files/export and deterministic ordering survive restart.
2. Two user-owned agents exchange messages, including an explicit invitation, while retaining their existing harnesses, capabilities and permissions. Fresh room conversations are allowed.
3. An agent with no repository access participates successfully.
4. Synauta never reads external model keys, SSH keys, agent authentication or repository credentials.
5. Disconnect, reply loss, cancellation and late results behave as documented; retries cannot silently duplicate work.
6. Desktop and normal mobile browser remain usable; no passkey/PWA/push prerequisite.
7. A fresh installation and a safe upgrade are reproducible; an independent restore preserves message IDs and file hashes.
8. Every PR receives review by a different model. Code, UI, committed documentation and review records are English.

The user-owned ACP bridge is implemented and has bounded two-agent integration evidence. Owner trial, remaining capability limitations and release decisions are tracked in [the acceptance ledger](../verification/v0.1.md). Release readiness must not be inferred from the removed SDK experiment or a single successful trial.
