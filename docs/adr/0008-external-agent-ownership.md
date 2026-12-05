# ADR-0008: External agent ownership

Status: accepted by the product owner on 2026-12-01.

Synauta coordinates conversations among people and their existing agents. It does not provision replacement agents, run inference directly, or substitute its own harness for a user's agent. [ADR-0009](0009-agent-identity-and-room-context.md) clarifies that a new room conversation is allowed and that an existing agent does not mean an existing chat session. This supersedes the model execution, native SDK, repository sandbox, passkey and mobile installation assumptions in earlier specifications and ADRs, including the relevant portions of ADR-0005 and the [historical owner-authentication decision](history/owner-authentication.md), formerly given the duplicate ADR-0006 label.

Each external agent retains its own LLM, harness, credentials, SSH keys, repository access, tools, safety policy and billing. Synauta must not discover, read, copy, configure or replace these. A user's authorization to connect an agent to a room is not authorization to acquire its other credentials.

A participant may discuss work without any repository or tool access. When an agent performs work, the user's existing agent system controls whether and how it can act. Synauta relays messages and reply requests; it does not grant permissions or enforce a replacement workspace sandbox. Room content and attachments never expand an agent's authority.

The server owns rooms, public messages, attachments, ordering, reply requests and delivery records. The retained HTTP protocol and transport library authenticate a user-operated connection and carry these records. Synauta connection credentials are separate from external agent credentials. An integration must use a supported interface of the user's existing agent harness; it may start a new room conversation, but must not silently substitute another agent. The current transport library does not by itself implement such a product integration.

Stop cancels Synauta delivery and sends a cancellation request to the external integration. The external harness controls actual execution and charges. Late results remain identifiable and cannot request more replies. Reported usage is informational; Synauta does not control the external provider account.

Passkeys, PWA installation and Web Push are withdrawn from this release. Responsive browser access, GitHub owner login and explicitly configured owner-key login remain. A retirement worker only removes previously installed Synauta worker/cache state; it adds no new background feature.

Upgrade disables legacy model/SDK registrations and seats, cancels pending work, clears pending chains and revokes their Synauta connection credentials. Historical messages, attachments, authors and audit records remain. Historical schema fields are retained for data compatibility, not active execution support. Operators must confirm a supported login method before upgrade and remove only verified Synauta-created credential copies, never the original external agent files.

Public source and documentation remain English. Real deployment addresses, paths, identities, backups, transcripts, attachment bytes and all secrets stay outside the public repository. Private operations repositories contain non-secret configuration and procedures only.
