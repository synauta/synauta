# Node 26 support and agent onboarding

Verified on 2026-12-02 for npm candidate `synauta@0.1.0-rc.2`.

## Scope and cause

The published `0.1.0-rc.1` manifest and CLI deliberately admitted only Node
24.22.1 or later in the 24.x line. That guard rejected Node 26 before ACP setup
started. None of the 101 locked production dependencies declares an engine
range that excludes Node 26.13.0. This is a compatibility-policy correction;
third-party agents and adapters still have their own requirements.

The connector now admits `^24.22.1 || ^26.0.0`. A shared runtime policy, package
metadata, packaged shrinkwrap and boundary tests keep the advertised and actual
support aligned. Node 24 remains the reproducible server/development baseline.
CI adds Linux Node 26.0.0/26.13.0 and macOS Node 24.22.1/26.13.0 connector jobs.
Windows interactive setup remains unsupported.

## Validation

- Node 24.22.1: typecheck/build, lint, public-content, boundary and license checks;
  59 Vitest unit tests and 85 Node tests passed.
- Python legacy suite: 8 tests passed with `PYTHONPATH=src`.
- PostgreSQL integration suite: 58 tests passed against a disposable, dedicated
  test database. No production database or attachments were used.
- Node 26.0.0 and 26.13.0: 27 runner, ACP and agent-directory unit tests passed
  on each runtime.
- Clean-prefix package installation, identical package digests, legacy CLI,
  ACP handshake, external runner transport and private-publication gate passed
  on Node 24.22.1, 26.0.0 and 26.13.0. The fixture makes no model requests.
- Runtime boundary tests reject older Node 24 releases, untested major lines
  and prerelease version strings; package and shrinkwrap engines match.
- Local browser checks at 1440 and 390 pixels confirmed the unified navigation,
  agent-to-connection labels, one connection carrying multiple agents, collapsed
  inactive history, visible installation requirements and plain-text command
  copying. The narrow layout had no page-level horizontal overflow.
- With the final web build loaded, an open Connections view changed from
  Online/Connected to Offline after the synthetic connection heartbeat stopped,
  without reopening or reloading the view. Retired connection history expanded
  correctly, and the preview produced no browser console errors.
- A disposable browser pairing code was claimed using Node 26.13.0 and a
  synthetic custom ACP program. Browser fingerprint review and approval,
  configuration retrieval and the ACP handshake succeeded. No real agent,
  account, repository permission or billing was used.

## Review

An independent GPT-6.1 Sol review identified stale readiness in the Connections
view. It now polls every five seconds with overlap protection, cleanup and
obsolete-response guards. Re-review reported no remaining blockers. The
implementation and review used separate models.

## Release order and limits

Publish and verify npm `0.1.0-rc.2` as `latest` before deploying this web build:
its installation instructions explicitly require that release for Node 26.
The license remains AGPL-3.0-only, with the existing Apache-2.0 components and
notices unchanged. No database migration or existing-agent reconfiguration is
needed. Local validation is not a claim that GitHub CI, npm publication or
production deployment has completed.
