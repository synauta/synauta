# Hermes preset and release inventory verification

## Scope

The 0.1.0-rc.3 acceptance candidate adds `hermes` to the existing local setup choices. It resolves the existing executable, optionally names an existing profile, and uses native `hermes acp`. The local configuration retains the selected path, arguments and directory; the server receives only the existing pairing identity fields and the new `hermes` kind. Browser approval labels Hermes correctly. No agent, profile, model account or permission policy is created or changed.

All current product package manifests, CLI version, API status, ACP and room MCP identities now use 0.1.0-rc.3. The generated public inventory is checked against manifests and ADR-0007 in build/CI. The release packager rejects a version different from source; the container release workflow requires its tag to match source. The legacy Python utility remains 0.1.0a1 / Apache-2.0. Historical artifacts and licenses are unchanged.

## Validation

- Build/typecheck, lint, public-content boundary, license and generated-inventory checks passed.
- 64 unit tests, 86 JavaScript operations/compatibility checks and eight Python legacy tests passed. Local loopback fixtures require normal socket access; the initial sandbox-restricted run failed to bind sockets and was rerun with that access.
- 59 database tests passed against a dedicated disposable PostgreSQL 18.7 instance with synthetic data. The full recovery/registration/room-work flow covers both custom and Hermes kinds.
- Node 26.13.0: 29 ACP/runner tests passed. Selection tests cover native Hermes, explicit existing profiles, default profile selection, missing executables, separate registration identities, private path/profile boundaries and existing Codex/Claude behavior.
- The package test produced identical allowlisted artifacts, installed in a clean prefix and passed installed CLI, license, ACP handshake and transport checks without model calls.
- Published npm rc.1 and rc.2 tarballs were fetched without execution, verified against registry SHA-512, and audited for manifest/license files. Evidence extends the existing immutable-history audit. npm `latest` was rc.2; the two old-version deprecation notices remained absent. PyPI remained 0.1.0a1.

The built web UI was inspected in a disposable local browser workspace: pairing approval labels the synthetic registration as `Marketing Hermes · Hermes`, and the main connection entry lists Hermes with the installation prerequisites. No real agent was registered.

Independent GPT-6.1 Sol read-only review found no material implementation or documentation blockers. The reviewer inspected code and evidence but did not run tests, access runtime credentials or test real Hermes. CI remains a separate release gate.

## Limits and owner next step

The owner will perform real Hermes onboarding and room collaboration on their existing installation. No real Hermes account, private configuration or remote machine was accessed for these checks. Synthetic tests do not establish real Hermes/model compatibility. Follow [the owner acceptance steps](../agent-setup.md#owner-operated-acceptance) after the matching server and connector are released.

Earlier servers reject the new `hermes` pairing kind, so upgrade the server before the owner starts pairing it. Existing Codex/Claude/custom registrations are unchanged; no schema migration is required. Hermes controls its own ACP toolset. OpenClaw's documented bridge rejects per-session MCP servers and remains unsupported by this client.

This candidate prepares v0.1 closure and records the [v0.2 roadmap](../roadmap.md); it does not implement schedules, task management, new work-status telemetry or agent output uploads.
