# ADR-0003: Versioned runner contract

Status: Accepted, 2026-11-30.

Server and runner communicate only through versioned HTTP/JSON under `/v1`. Neither imports the other's implementation. Shared Zod contracts are allowed and protocol conformance tests are required. Agent credentials and local repository paths stay on the runner host.

The Foundation provides shared adapter interfaces and candidate message schemas. These do not implement registration, scheduling, leases, cancellation delivery or replay protection. The server's generated OpenAPI advertises only implemented routes; runner routes and their conformance suite arrive together in v0.0.4. Wire validation cannot establish authorization or validate a lease against persisted state.

Server source imports are checked in CI. SDK experiments are isolated in a development-only workspace and excluded from the server image. A future runner in another language can implement the same protocol without importing TypeScript implementation code.
