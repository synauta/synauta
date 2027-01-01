#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Deploy the current commit to a separate trial server over SSH, or show its
// status. The source is streamed from `git archive`; nothing is pushed or
// published. Topology (host, directory, port, origin) comes from a private
// environment file, never from this repository.
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';

const sourceRoot = fileURLToPath(new URL('..', import.meta.url));
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { env: { type: 'string' }, keep: { type: 'string', default: '5' }, help: { type: 'boolean', default: false } },
});
const command = positionals[0] ?? 'deploy';
if (values.help || !['deploy', 'status'].includes(command) || !values.env) {
  console.info(`Usage: node scripts/next-deploy.mjs deploy|status --env FILE [--keep 5]

FILE is a private JSON environment:
  {"ssh":"HOST","directory":"/abs/dir","project":"synauta-next","port":10110,
   "publicOrigin":"https://trial.example","uid":501}

deploy builds the committed HEAD on HOST and starts it. Until DIR/shared/.local/auth/auth.json
exists, the server listens on loopback with owner-key login only (reach it through an SSH tunnel).`);
  process.exit(values.help ? 0 : 1);
}

const env = JSON.parse(readFileSync(values.env, 'utf8'));
const plain = value => typeof value === 'string' && /^[A-Za-z0-9_./:@-]+$/.test(value);
if (!plain(env.ssh) || !plain(env.directory) || !env.directory.startsWith('/') || !/^[a-z0-9-]+$/.test(env.project ?? '')
  || !Number.isInteger(env.port) || env.port < 1024 || env.port > 65535 || !Number.isInteger(env.uid)
  || !/^https:\/\/[a-z0-9.-]+(:[0-9]{2,5})?$/.test(env.publicOrigin ?? '')) throw new Error('Invalid environment file. See --help.');
if (/(^|-)hosted$|prod/.test(env.project)) throw new Error('Refusing a production-looking Compose project name.');

const remote = (script, input) => {
  const result = spawnSync('ssh', ['-o', 'BatchMode=yes', env.ssh, 'bash -s'], { input: (input ?? '') + script, encoding: 'utf8', stdio: ['pipe', 'inherit', 'inherit'] });
  if (result.status !== 0) throw new Error(`Remote step failed on ${env.ssh} (exit ${result.status}).`);
};
const vars = `set -euo pipefail
export PATH="/usr/local/bin:/opt/homebrew/bin:$PATH"
DIR='${env.directory}'; PROJECT='${env.project}'; PORT='${env.port}'; ORIGIN='${env.publicOrigin}'; UID_='${env.uid}'
SHARED="$DIR/shared"
# An optional operator-written local.override.yaml (for example notification
# configuration) is kept across deployments.
compose() { docker compose -p "$PROJECT" --project-directory "$SHARED" -f "$RELEASE/compose.yaml" -f "$SHARED/release.override.yaml" $( [ -f "$SHARED/local.override.yaml" ] && printf -- '-f %s' "$SHARED/local.override.yaml" ) "$@"; }
`;

if (command === 'status') {
  remote(`${vars}
[ -f "$SHARED/current.json" ] || { echo "No trial deployment in $DIR."; exit 0; }
echo "Deployed: $(cat "$SHARED/current.json")"
docker ps --filter "label=com.docker.compose.project=$PROJECT" --format '{{.Names}}\t{{.Status}}'
printf 'Health: '; curl -fsS "http://127.0.0.1:$PORT/health/ready" && echo || echo unavailable
`);
  process.exit(0);
}

const git = (...args) => execFileSync('git', args, { cwd: sourceRoot, encoding: 'utf8' }).trim();
if (git('status', '--porcelain')) throw new Error('Commit your changes first. A trial deployment must match an exact commit.');
const commit = git('rev-parse', 'HEAD');
const short = commit.slice(0, 12);
const builtAt = new Date().toISOString();
console.info(`Deploying ${short} to ${env.ssh}:${env.directory} (${env.project}).`);

// 1. Stream the committed source. No push, no registry.
const archive = execFileSync('git', ['archive', '--format=tar', commit], { cwd: sourceRoot, maxBuffer: 1 << 30 });
const upload = spawnSync('ssh', ['-o', 'BatchMode=yes', env.ssh, `set -e; R='${env.directory}/releases/${commit}'; rm -rf "$R.tmp"; mkdir -p "$R.tmp"; tar -xf - -C "$R.tmp"; rm -rf "$R"; mv "$R.tmp" "$R"`], { input: archive, stdio: ['pipe', 'inherit', 'inherit'] });
if (upload.status !== 0) throw new Error('Uploading the source failed.');

// 2. Private state, build, migrate and start. Secrets are generated on the host
//    once and never leave it.
remote(`${vars}
RELEASE="$DIR/releases/${commit}"
umask 077
mkdir -p "$SHARED/.local/secrets" "$SHARED/.local/auth" "$SHARED/.local/attachments" "$SHARED/.local/updates"
chmod 700 "$SHARED" "$SHARED/.local" "$SHARED/.local/"*
for name in database owner-token; do [ -s "$SHARED/.local/secrets/$name" ] || openssl rand -hex 32 > "$SHARED/.local/secrets/$name"; done
chmod 600 "$SHARED/.local/secrets/"*
if [ -f "$SHARED/.local/auth/auth.json" ]; then MODE=public; PUBLIC="$ORIGIN"; AUTH=/run/synauta-auth/auth.json; else MODE=loopback; PUBLIC="http://127.0.0.1:$PORT"; AUTH=; fi
cat > "$SHARED/release.override.yaml" <<YAML
services:
  migrate:
    build: {context: "$RELEASE", args: {SYNAUTA_BUILD_COMMIT: "${commit}", SYNAUTA_BUILD_TIME: "${builtAt}"}}
    image: "synauta-next:${short}"
  server:
    build: {context: "$RELEASE", args: {SYNAUTA_BUILD_COMMIT: "${commit}", SYNAUTA_BUILD_TIME: "${builtAt}"}}
    image: "synauta-next:${short}"
YAML
cat > "$SHARED/.env" <<ENV
COMPOSE_PROJECT_NAME=$PROJECT
SYNAUTA_UID=$UID_
SYNAUTA_PORT=$PORT
PUBLIC_ORIGIN=$PUBLIC
AUTH_CONFIG_FILE=$AUTH
SYNAUTA_UPDATE_CHECK=0
CONNECTOR_COMMAND=synauta-next
ENV
compose build server
compose up -d --wait --wait-timeout 180
for i in $(seq 1 30); do curl -fsS "http://127.0.0.1:$PORT/health/ready" >/dev/null && break; sleep 2; done
curl -fsS "http://127.0.0.1:$PORT/health/ready" >/dev/null
printf '{"commit":"${commit}","image":"synauta-next:${short}","mode":"%s","origin":"%s","deployedAt":"%s"}\\n' "$MODE" "$PUBLIC" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$SHARED/current.json"
# Keep the newest releases; never remove the one just deployed.
ls -1t "$DIR/releases" | grep -v '\\.tmp$' | tail -n +$(( ${Number(values.keep)} + 1 )) | while read -r old; do [ "$old" = "${commit}" ] || rm -rf "$DIR/releases/$old"; done
echo "Trial server ${short} is ready ($MODE): $PUBLIC"
[ "$MODE" = loopback ] && echo "Browser login is not configured yet. Owner-key login is available through: ssh -L $PORT:127.0.0.1:$PORT ${env.ssh}"
exit 0
`);
