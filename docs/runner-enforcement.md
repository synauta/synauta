# External-agent authority

Synauta authenticates connections, scopes room delivery, validates results and applies delivery limits. It does not install a sandbox around an existing agent or grant that agent tools and repository access. Those controls belong to the external harness and its user.

Capability declarations are descriptive, not permission grants. All tool/repository capabilities can be absent while chat remains available. See [ADR-0008](adr/0008-external-agent-ownership.md).
