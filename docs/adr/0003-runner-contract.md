# ADR-0003: Versioned runner contract

Status: Accepted, 2026-11-30.

Server and runner communicate only through versioned HTTP/JSON under `/v1`. Neither imports the other's implementation. Shared Zod contracts are allowed and protocol conformance tests are required. Agent credentials and local repository paths stay on the runner host.

The Foundation provides shared adapter interfaces and candidate message schemas. These do not implement registration, scheduling, leases, cancellation delivery or replay protection. The server's generated OpenAPI advertises only implemented routes; runner routes and their conformance suite arrive together in v0.0.4. Wire validation cannot establish authorization or validate a lease against persisted state.

Server source imports are checked in CI. SDK experiments are isolated in a development-only workspace and excluded from the server image. A future runner in another language can implement the same protocol without importing TypeScript implementation code.

## 0.4.2 connector admission

Software SemVer is separate from the protocol range. Registration and
re-registration require a valid 0.4.x software report and protocol v1.
A heartbeat may omit unchanged metadata only after successful registration.
The server checks the stored version before claim replay and lease renewal.
HTTP 409 `runner_unsupported` stops negotiation. Schema negotiation within
0.4 always keeps software metadata and the baseline capabilities.

This enforces the cutoff announced in 0.4.1. Before 1.0, support ends after
one release of warning in the changelog. Public build and registry helpers
remain Apache-2.0 utilities in contracts.

The server stores only connector build identity, host label, installation method and protocol range in owner-scoped inventory. Agent credentials, repository paths, transcripts and models are excluded from telemetry and external release checks. Private hosting selects deployment/update policy; generic runtime behavior belongs to this public repository.
