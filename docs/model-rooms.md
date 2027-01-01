# Retired model execution

Synauta no longer configures providers, stores model keys or invokes models. Existing model registrations and historical replies remain visible as retired records. They cannot be queued or retried.

Users connect their own existing agents, which retain their LLM, harness, credentials and permissions. See [connections](runners.md) and [ADR-0008](adr/0008-external-agent-ownership.md). The old model setup instructions are available in Git history only.
