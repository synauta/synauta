# ADR-0003: Versioned runner contract

Status: Accepted, 2026-11-30.

Server and runner communicate only through versioned HTTP/JSON under `/v1`. Neither imports the other's implementation. Shared Zod contracts are allowed and protocol conformance tests are required. Agent credentials and local repository paths stay on the runner host.

The Foundation provides shared adapter interfaces and candidate message schemas. These do not implement registration, scheduling, leases, cancellation delivery or replay protection. The server's generated OpenAPI advertises only implemented routes; runner routes and their conformance suite arrive together in v0.0.4. Wire validation cannot establish authorization or validate a lease against persisted state.

Server source imports are checked in CI. SDK experiments are isolated in a development-only workspace and excluded from the server image. A future runner in another language can implement the same protocol without importing TypeScript implementation code.

## 0.2.1 optional version telemetry

The owner-approved version-visibility scope extends v1 with optional software metadata on registration and heartbeat. Software SemVer is distinct from the protocol range. Responses include new fields only when the registering connector advertises telemetry, so existing strict v1 response readers remain valid. New connectors retry a rejected optional extension without removing negotiated work features; a compatibility refusal never falls back to an unversioned registration.

An unversioned legacy connection is unknown, not presumed to be a particular release. Server 0.4.1 refuses connectors below 0.2.0 and warns connectors below 0.4.0; server 0.4.2 accepts only 0.4 connectors and refuses connectors that report no version. Before 1.0, support ends after one release of warning, which the changelog states. Public build information and public registry metadata helpers remain Apache-2.0 client/protocol utilities in contracts; no server or agent execution implementation moves into that package.

The server stores only connector build identity, host label, installation method and protocol range in owner-scoped inventory. Agent credentials, repository paths, transcripts and models are excluded from telemetry and external release checks. Private hosting selects deployment/update policy; generic runtime behavior belongs to this public repository.
