# ADR-0006: Public product and private hosted operations

Status: accepted in the owner-approved Rev 2 specification.

The public Synauta repository contains the server, web interface, runner, built-in adapters and generic deployment/recovery tooling needed for a single-owner installation. Product features must not require a private fork or an official-hosted-service endpoint.

The private operations repository contains actual hostnames, paths, deployment configuration, release orchestration, monitoring and backup policy for the hosted service. Later multi-tenant sign-up, billing and organization management belong there when needed. Secrets, conversations and databases are not repository content in either repository.

Hosted deployments consume reviewed, tagged public artifacts. Generic code and self-hosting documentation remain public; actual operational configuration stays private. This decision does not authorize a specific release, deployment, cloud purchase or transfer of private data.
