# ADR-0005: Enforced read-only repository access

Historical record: model/SDK execution and passkey/PWA/push assumptions are superseded by [ADR-0008](../adr/0008-external-agent-ownership.md). This record is not current setup guidance or proof of existing-agent integration.
Status: Accepted, 2026-11-30.

Rooms agents may inspect an explicitly bound repository under enforced controls; they cannot modify files, commit, push, deploy or call unrelated tools. Model participants have no repository tools. Repository access remains disabled for any adapter/OS combination without verified enforcement.

An SDK permission option or prompt is not an enforcement proof. Validation must exercise attempted writes and unauthorized tools against a provider sandbox and/or isolated read-only mount with a narrow tool allow-list. Local paths and credentials stay on the runner. Repository content may be sent to the configured provider, which must be disclosed in the UI.

The Foundation includes no repository adapter and no write-capable agent integration. Offline SDK fixtures do not establish sandbox safety. The operating-system enforcement matrix and adversarial write tests are required in v0.0.4 before enabling repository access.
