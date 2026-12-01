# Deployment

Synauta's server stores rooms, messages, attachments and delivery state. It does not host agents or call inference providers. External agents remain in their users' existing systems. A small host must still have adequate capacity for PostgreSQL, the web service and attachments; measure available memory and competing workloads rather than assuming a fixed minimum.

Use the same reviewed public artifact locally and in private hosting. Keep real hostnames, network addresses, paths and credentials in private deployment configuration. Bind the application to loopback behind the chosen TLS proxy/Tunnel, keep PostgreSQL private and require owner login. Cloudflare Access is optional; application authentication is mandatory.

See [self-hosting](self-hosting.md), [authentication](remote-authentication.md) and [connections](runners.md). Backups need a configurable private destination and verified restore. They require no S3 service and never belong in Git. Do not activate a schedule or choose another workload's resources without the operator's deployment decision.
