# Repository-agent enforcement matrix

The v0.0.4 adapters pin Claude Agent SDK 0.3.332 and Codex SDK/CLI 0.172.0. Revalidate this matrix before upgrading SDKs or enabling another operating system. Prompt wording is guidance, not the security boundary.

| Operation | Claude Agent | Codex Agent | Independent enforcement |
| --- | --- | --- | --- |
| Read committed text | Fixed Synauta MCP tools | Fixed Synauta MCP tools | Immutable blob map; exact path membership; bounded reads |
| Write repository files | Built-ins absent; hook denies unknown tools | Shell, unified execution and patch features disabled | macOS deny-default sandbox permits writes only in isolated session/output directories |
| Commit or push | No shell or Git tool | No shell or Git tool | Repository path is absent from SDK filesystem grants; snapshot reader uses fixed read-only Git commands |
| Read unrelated user files | No filesystem tools | No shell/filesystem execution tools | Sandbox blocks other user directories and symlink escapes |
| Invoke unrelated integrations | Strict MCP configuration, empty settings sources | Isolated Codex home, fixed required MCP server | No owner plugins/settings imported; only four tools registered |
| Create downloadable report | `publish_file` | `publish_file` | Filename/content bounds; output directory separate from repository; fenced server upload |
| Invite another participant | `request_reply` | `request_reply` | Room mode, registered target, chain and follow-up limits checked by the server |

The sandbox allows SDK runtime/system reads, executable mapping, required macOS service lookups and outbound provider networking. It is not a general-purpose untrusted-binary sandbox or a network egress firewall. The SDK itself must read its isolated authentication state. The model-facing capability boundary is the fixed tool catalog combined with filesystem enforcement. Native startup probes both the OS write denial and the actual MCP catalog before invoking a provider. Missing controls fail closed.

Codex's four owned room tools have explicit per-tool approval configuration; arbitrary tools are not approved. Claude has a matching allowlist and a deny hook. Managed system policy remains authoritative and may still prevent execution. Neither adapter disables managed system requirements.

Security regressions exercise direct writes, unrelated reads, symlink writes, undeclared write/shell/commit/push/external tools, traversal and split-delta redaction with synthetic data. These tests run on macOS in CI. Linux CI verifies protocol and application behavior; native repository execution on Linux/Windows is intentionally unavailable until equivalent controls are implemented and tested.
