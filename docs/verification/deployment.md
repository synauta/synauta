# Deployment tooling verification

Historical record: model/SDK execution and passkey/PWA/push assumptions are superseded by [ADR-0008](../adr/0008-external-agent-ownership.md). This record is not current setup guidance or proof of existing-agent integration.
This increment prepares immutable server-image deployment and consistent backup/recovery. It does not activate a remote instance, merge the preceding product PRs or publish a container release.

## Checks and recovery drill

Passed locally: 50 unit tests, 43 Node tests, 39 PostgreSQL tests, eight Python tests and five SDK tests (145 total), plus typecheck/build, lint/public-boundary checks and workflow YAML parsing. The production profile ran against the already verified application image without rebuilding product code.

The reusable `scripts/test-deployment.mjs` creates two randomly named disposable deployments with synthetic credentials and no provider configuration. It sends a message with an attachment, takes a consistent backup, verifies checksum corruption is rejected before target creation, restores to a new volume, checks the original message and exact file bytes/SHA-256, refuses a second restore over that instance, and verifies restart persistence. It then removes only its own temporary projects/volumes. This drill also runs in the Compose CI job.

Archive tests reject traversal, symlinks, hard links, duplicate names and oversized entries. Storage-plan tests reject renamed/external/bind/custom database storage, altered initialization, moved/nested attachment mounts and running mount drift. A macOS archive-metadata incompatibility found during the first drill was corrected by disabling Apple metadata in the generated backup archive. Backup completion now waits for server health after restart.

## Independent review

GPT-6.1 Sol independently reviewed the deployment and recovery implementation. Findings about the actual database volume target and attachment mount drift were fixed, covered by negative tests and re-reviewed. The reviewer independently ran all15 operation-safeguard tests; final review found no remaining high-confidence blocker.

## Remaining release and hosted acceptance

The GHCR workflow is manual and has not published anything. It requires a reviewed mainline release tag, uses ephemeral GitHub package credentials, refuses existing tags, fails closed on an inconclusive registry check and builds both supported CPU architectures. Registry publication, package visibility and anonymous pull must be verified at the actual release step.

Host-specific configuration is private. A real hosted trial still needs the approved artifact and activation, final OAuth callback/owner login, physical-device passkey and installation, mobile-data attachment use, and measured resource/restart behavior. Licensing/CLA/trademark work from the revised broader specification and native runner/push increments are separate remaining work; this document makes no claim that the complete v0.1 specification has shipped.
