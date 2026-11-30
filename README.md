# Synauta

**Independent agents. Shared conversations.**

Synauta Rooms is a self-hosted place for a human, models and independent agents to discuss a shared problem. Development follows the [Rooms v0.1 specification](docs/specs/rooms-v0.1.md), one milestone at a time.

Current development milestone: **v0.0.2 Model rooms**. Persistent rooms, model participants, ordered mentions, shared context, durable runs and a CLI are implemented. The web UI and native agent runners are later milestones. See [verification status](docs/verification/v0.0.2.md), including the live-provider acceptance gate.

## Start Model Rooms

Prerequisites: Docker with Compose, and Node.js 24.22.1. No provider account or API key is needed.

```bash
node scripts/setup-local.mjs
docker compose up --build --wait
node scripts/status.mjs
```

The helper creates ignored local secret files and preserves existing credentials. The server listens only on `127.0.0.1:18790`; PostgreSQL has no published port. `GET /health/live` and `/health/ready` return availability only. `/v1/status` and `/v1/openapi.json` require the owner bearer credential stored in `.local/secrets/owner-token`; the status helper reads it without printing it. Never paste that file into an issue or commit it.

`docker compose down` stops services and retains the database volume. Starting again reapplies migrations safely. `docker compose down --volumes` **deletes the local database**; use it only for a disposable test deployment. Changing a generated database password does not rotate the password in an existing volume.

The bootstrap bearer API protects this single-owner development deployment. Browser login and runner credentials will be designed before their respective features ship. Keep this milestone local; remote deployment requires TLS and an approved application authentication design.

## Try a conversation

Follow the [model-room quickstart](docs/model-rooms.md) to configure a private OpenAI-compatible provider (including LiteLLM), register two models and exchange replies through `pnpm rooms`. Provider credentials stay in ignored local files; only non-secret references enter PostgreSQL. Calls may incur provider charges.

The CLI is available now for local testing. The planned web milestone v0.0.3 adds browser access; v0.0.4 adds native agents. See [deployment stages](docs/deployment.md).

## Develop

Use Node 24.22.1 and pnpm 10.33.2 (`corepack pnpm --version` can resolve the pinned package manager).

```bash
pnpm install --frozen-lockfile
pnpm typecheck
pnpm lint
pnpm test
pnpm test:spike
PYTHONPATH=src python3 -m unittest discover -s tests -p 'test_*.py'
```

Run `pnpm test:db` with `TEST_DATABASE_URL` pointing to an isolated PostgreSQL 18 database named `synauta_test...`. CI provisions this automatically. These tests run real SQL and refuse an ordinary application database; they do not silently skip when the database is missing. Generate reviewed migrations with `pnpm db:generate`.

For a local non-container process, provision an empty PostgreSQL database, set `DATABASE_URL`, `OWNER_TOKEN_FILE` and optionally `PORT`, then run `pnpm build`, `pnpm db:migrate` and `pnpm dev`. Never commit environment files. The reference Compose deployment reads database and owner secrets from mounted files. If you change the Compose port, set `SYNAUTA_URL` to the corresponding loopback URL when running the status helper.

| Directory | Responsibility |
| --- | --- |
| `apps/server` | Hono service, configuration, PostgreSQL schema and migrations |
| `packages/contracts` | Shared Zod wire schemas and provider-neutral adapter interface |
| `packages/cli` | Authenticated model-room CLI |
| `packages/sdk-spike` | Development-only SDK transport experiments |
| `docs/adr` | Accepted architecture decisions |
| `docs/verification` | Milestone evidence and limitations |
| `src/synauta`, `js`, `tests` | Previously published configuration utility and regression tests |

The workspace is private and cannot be accidentally published to npm. Existing `synauta@0.1.0-alpha.1` and Python `synauta==0.1.0a1` remain configuration utilities; neither installs Rooms. Their usage is documented in the [legacy CLI guide](docs/legacy-configuration-cli.md).

Read [CONTRIBUTING](CONTRIBUTING.md), [SECURITY](SECURITY.md), the [public repository policy](docs/public-repository-policy.md) and the [runtime spike](docs/spikes/sdk-runtime.md). The full Rooms v0.1 acceptance tests remain pending until the later milestones.

## License

[Apache License 2.0](LICENSE).
