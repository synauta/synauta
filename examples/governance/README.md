# Governance example

These files are synthetic examples, not an active workspace configuration.

Run `synauta governance validate examples/governance` from the source checkout
after building. The validator works offline and does not read agent credentials.
In CI, install a Synauta version that includes the validator and run the same
command against your governance directory; a failure exits with status 1.

Keep charter, policies and roles at the directory root. Each goal belongs in
`goals/<id>.yaml`. Goal IDs must match filenames; roles may reference only declared
goals. Use one YAML 1.2 document per file, without tags, aliases, anchors or duplicate
keys. Individual files are limited to 64 KiB and the bundle to 1 MiB/100 goals.
Dates use `YYYY-MM-DD`; daily schedules use `minute hour * * *` and an IANA timezone.
The validator does not activate a schedule or grant any permission.

Agent IDs are governance role identifiers. Binding them to existing room
participants is a separate owner configuration step. A role cannot grant merge
rights or replace the agent's existing permissions. Unknown categories use the
charter's default decision level. The first matching rule applies to known
categories; place restrictive rules before broad defaults.

Protect the governance branch, keep secrets and private conversations elsewhere,
and use approved human mergers. Validation alone is not proof of approval.
