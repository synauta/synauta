# Deployment stages

Keep deployment details, actual hostnames, network addresses and credentials in private local configuration. The same reviewed Compose stack should be exercised locally before moving to a persistent host.

| Stage | Access | Suggested environment |
| --- | --- | --- |
| v0.0.2 Model rooms | Authenticated CLI/API; real model conversations | Local workstation with PostgreSQL and the server in Compose |
| v0.0.3 Web | Browser, SSE, login and room controls | Always-on private host, after authentication/TLS and backups are verified |
| v0.0.4 Agents | Native Claude/Codex participants | Runners on hosts with their own local repositories and logins |
| v0.1.0 | Reproducible install and two-host dogfooding | Versioned image/runner distribution after acceptance |

The model-only server calls remote inference endpoints; it does not load model weights. Do not infer capacity from that fact alone. Measure the server, PostgreSQL, Docker runtime and existing workloads under representative conversations. Capacity figures from an idle sample are not peak-load evidence. Build images outside a constrained production host where practical.

A small shared cloud instance should be used only after checking available memory, swap pressure, disk space, CPU burst capacity and existing application peaks. Protect the existing application with a separate Compose project, measured resource limits and separate database/volumes. More memory or an otherwise idle host is preferable to relying on swap. No remote deployment or migration of an existing workload is part of this milestone.

For private remote CLI access, keep the server bound to loopback and use an SSH tunnel to a local port. The application bearer credential is still required. For remote browser access, terminate TLS and set `PUBLIC_ORIGIN` to the exact HTTPS origin. The owner login is still required; a private network alone is not authorization. Local SSH-tunnel browser access can use a loopback HTTP origin matching `PUBLIC_ORIGIN`. Backups need an owner-controlled destination and a tested restore procedure. Never put production dumps into Git.

At deployment time, benchmark the final image and record resource measurements privately. Choose placement based on that evidence rather than a fixed memory promise. Do not publish personal host inventories as part of milestone verification.

The reviewed generic image profile and consistent backup/restore procedure are described in [versioned self-hosting](self-hosting.md). Actual deployment activation still requires its own acceptance.
