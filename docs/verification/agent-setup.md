# Guided agent connection verification

## Implemented scope

Room-first **Add agent** and account-library connection flows, short-lived owner-scoped pairing, browser fingerprint approval, immutable proposals, atomic registration, local credential/configuration generation, recovery, optional reply checks and explicit selection of the user's existing harness executable. Existing manual connections remain available under Advanced settings. Migration `0009_black_omega_red` adds the pairing table; existing room and connection records are unchanged.

The code and documentation preserve the owner's approved boundary: no replacement agent, model/provider override, external credential reader, mandatory repository access or forced read-only sandbox. Scheduling and task management remain separate work. Hosted activation and package publication are not implied by implementation.

## Automated validation

- Build/typecheck, lint, public-content check and server/client import boundaries pass.
- 56 unit tests, 49 JavaScript compatibility/operations tests and 8 Python compatibility tests pass.
- 58 database tests pass against a dedicated disposable PostgreSQL 18.7 database. No production data is used.
- Pairing tests cover competing claimants, concurrent approval/rejection, idempotency, expiry, owner isolation, wrong credentials, fingerprint mismatch, CSRF, exact machine-route matching, rate limits, allocation limits, revocation/rotation and private local file generation.
- Recovery coverage includes a lost initial claim response, approval in the browser, expiry of the original ten-minute code and subsequent credential-proven recovery of the same registration.
- Process tests interrupt a synthetic detached ACP child during initialization with SIGTERM and SIGHUP and verify it exits. The interactive wizard also cancels input and in-flight approval polling on terminal interrupt, EOF and process signals. Existing permission forwarding and cancellation regressions remain enabled.
- Local-file tests reject symbolic links and shared-readable secret files, allow a user-owned 0755 container directory while creating a 0700 connection beneath it, and reject server-injected executable fields or mismatched agent registrations.
- Clean-prefix package validation produces identical allowlisted artifacts, installs with scripts disabled, exposes `acp setup`, rejects noninteractive wizard use, initializes synthetic ACP and verifies the installed transport. The candidate remains private and unpublished.

## Interactive acceptance

A local browser and the actual interactive CLI were exercised with a synthetic ACP process: create Room → Add agent → create code → select existing custom executable and working directory → compare fingerprint → approve → optional reply check → Connected → select registration → Add to room → send a mention → observe the public reply in the Room. Code, approval and completion layouts were visually inspected. The connector was stopped and its exact synthetic connection directory removed afterward.

This verification did not prompt a real vendor model or modify any existing live agent connection. Existing Codex/Claude integration evidence remains in [v0.0.6](v0.0.6.md). The optional real-account path is exercised structurally with a synthetic ACP agent, not claimed as a new paid-model acceptance run.

## Independent review and limits

GPT-6.1 Sol performed read-only review independently of the implementation model. Its recovery-deadline and terminal-close findings were fixed and covered by regression tests. Final re-review found no unresolved substantive issues. The reviewer inspected tests and evidence; it did not rerun them or access live agents.

The guided wizard supports interactive macOS/Linux terminals. Adapters are installed explicitly by the user. Web status is based on the existing heartbeat; login failures and permission requests remain in the terminal. There is no background service, auto-installation of vendor agents, durable cross-harness session resume, or automatic reactivation of revoked connections. The published configuration alpha lacks the wizard; source and local-candidate instructions are explicit.

CI, merge, hosted deployment and registry publication are tracked as separate release actions in the PR. This document alone does not declare v0.1 complete.

## 0.4.3 profile and memory verification

- The setup tests use a temporary Hermes directory and a synthetic ACP executable.
  Two selected profiles load different fixture settings, have distinct registrations
  and keep local names and paths out of pairing. Empty and deleted profiles are skipped.
- The memory test mixes shared Codex duplicates with private Codex, Claude Code
  and custom state. It checks folder permissions, sign-in guidance and saved settings
  after extension and reconnect. Invalid custom variable names fail before pairing.
- A PostgreSQL pairing test changes two Hermes display names before reconnect.
  Each registration keeps its original room identity.
- A local static render of the connection card showed the shared account and
  usage limit notice. No paid model calls or live account sign-ins were tested.
  Folder separation depends on each program honoring its state variable.
