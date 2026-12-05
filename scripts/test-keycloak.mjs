// SPDX-License-Identifier: AGPL-3.0-only
// Isolated integration harness. No existing database, realm or agent is used.
import { spawn, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:https';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = mkdtempSync(join(tmpdir(), 'synauta-keycloak-test-'));
const suffix = randomUUID().slice(0, 12);
const containers = [];
const docker = (...args) => execFileSync('docker', args, {encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}).trim();
let upstream, child;
const key = join(root, 'key.pem'), cert = join(root, 'cert.pem');
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-keyout', key, '-out', cert,
  '-subj', '/CN=Synauta disposable integration', '-addext', 'subjectAltName=IP:127.0.0.1'], {stdio: 'ignore'});
const proxy = createServer({key: readFileSync(key), cert: readFileSync(cert)}, (req, res) => {
  if (!upstream) {res.writeHead(503).end(); return;}
  const forward = request(upstream + req.url, {method: req.method, headers: {...req.headers,
    'x-forwarded-proto': 'https', 'x-forwarded-host': req.headers.host, 'x-forwarded-port': String(proxy.address().port)}}, response => {
    res.writeHead(response.statusCode, response.headers); response.pipe(res);
  });
  forward.on('error', () => res.writeHead(502).end()); req.pipe(forward);
});
function cleanup() {
  child?.kill('SIGTERM'); proxy.closeAllConnections(); proxy.close();
  for (const name of containers.reverse()) {try {docker('rm', '--force', '--volumes', name);} catch { /* May already be removed. */ }}
  rmSync(root, {recursive: true, force: true});
}
process.once('SIGINT', () => {cleanup(); process.exit(130);});
process.once('SIGTERM', () => {cleanup(); process.exit(143);});
try {
  await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve));
  const origin = `https://127.0.0.1:${proxy.address().port}`;
  const realm = {
    realm: 'synauta-test', enabled: true, sslRequired: 'all', registrationAllowed: false,adminPermissionsEnabled:true,
    displayName: 'Synauta', loginTheme: 'synauta-password-test', accountTheme: 'synauta',
    attributes: {frontendUrl: origin},
    // Render provider choices without contacting upstreams. Tests use only local
    // synthetic credentials, never these placeholder OAuth applications.
    identityProviders: ['github', 'google'].map(alias => ({alias, providerId: alias,
      displayName: alias === 'github' ? 'GitHub' : 'Google', enabled: true, trustEmail: false,
      config: {clientId: 'synthetic-unused-provider', clientSecret: 'synthetic-unused-secret'}})),
    roles: {client: {'synauta-web': [{name: 'synauta-user'},{name:'unrelated-role'}]}},
    clients: [{clientId: 'synauta-web', protocol: 'openid-connect', publicClient: false,
      secret: 'synthetic-client-secret-only', standardFlowEnabled: true, directAccessGrantsEnabled: false,
      implicitFlowEnabled: false, serviceAccountsEnabled: false, fullScopeAllowed: true,
      redirectUris: ['https://rooms.example.invalid/auth/oidc/callback','https://console.example.invalid/auth/oidc/callback'],
      attributes: {'pkce.code.challenge.method': 'S256', 'id.token.signed.response.alg': 'RS256'},
      protocolMappers: [{name: 'Synauta admission', protocol: 'openid-connect', protocolMapper: 'oidc-usermodel-client-role-mapper',
        config: {'usermodel.clientRoleMapping.clientId': 'synauta-web', 'claim.name': 'resource_access.synauta-web.roles',
          'jsonType.label': 'String', multivalued: 'true', 'id.token.claim': 'true', 'access.token.claim': 'true'}}]},
      ...['test-setup','trial-access'].map(clientId=>({clientId,protocol:'openid-connect',publicClient:false,
        secret:'synthetic-service-secret-only',standardFlowEnabled:false,directAccessGrantsEnabled:false,serviceAccountsEnabled:true,fullScopeAllowed:true}))],
    users: ['owner', 'friend', 'outsider'].map((username, i) => ({
      id: `00000000-0000-4000-8000-00000000000${i + 1}`, username, enabled: true,
      firstName: username, lastName: 'Synthetic', email: `${username}@example.invalid`, emailVerified: true,
      credentials: [{type: 'password', value: 'synthetic-password-only', temporary: false}],
      ...(username === 'outsider' ? {federatedIdentities:[{identityProvider:'google',userId:'synthetic-outsider',userName:'outsider@example.invalid'}]} : {clientRoles: {'synauta-web': ['synauta-user']}})
    })).concat([{username:'service-account-test-setup',enabled:true,serviceAccountClientId:'test-setup',clientRoles:{'realm-management':['realm-admin']}}])
  };
  const importRoot = join(root, 'import'), themeRoot = join(root, 'themes');
  mkdirSync(importRoot); mkdirSync(themeRoot);
  cpSync(resolve('themes/synauta'), join(themeRoot, 'synauta'), {recursive: true});
  mkdirSync(join(themeRoot, 'synauta-password-test', 'login'), {recursive: true});
  writeFileSync(join(themeRoot, 'synauta-password-test', 'login', 'theme.properties'),
    'parent=synauta\npasswordLoginEnabled=true\n');
  for (const fixture of [realm,
    {...realm, realm: 'synauta-provider-test', loginTheme: 'synauta', users: [], registrationAllowed: true, resetPasswordAllowed: true},
    {...realm, realm: 'synauta-empty-test', loginTheme: 'synauta', users: [], identityProviders: []},
    {...realm, realm: 'synauta-password-only-test', users: [], identityProviders: []}
  ]) writeFileSync(join(importRoot, fixture.realm + '-realm.json'), JSON.stringify(fixture), {mode: 0o644});
  const kc = `synauta-test-keycloak-${suffix}`, db = `synauta-test-identity-db-${suffix}`;
  containers.push(kc);
  docker('run', '--detach', '--name', kc, '--publish', '127.0.0.1::8080', '--mount', `type=bind,src=${importRoot},dst=/opt/keycloak/data/import,readonly`,
    '--mount', `type=bind,src=${themeRoot},dst=/opt/keycloak/themes,readonly`,
    'quay.io/keycloak/keycloak:26.8.0@sha256:27b3230fbabb8c9ff3c66c864cf09dcd8a41aca82e5100679d109ef0eeb05741',
    'start-dev', '--import-realm', '--hostname=https://shared.example.invalid', '--proxy-headers=xforwarded');
  upstream = 'http://' + docker('port', kc, '8080/tcp');
  containers.push(db);
  docker('run', '--detach', '--name', db, '--publish', '127.0.0.1::5432',
    '--env', 'POSTGRES_USER=synauta_test', '--env', 'POSTGRES_PASSWORD=synthetic-db-password-only', '--env', 'POSTGRES_DB=synauta_test_identity',
    'postgres:18.7-bookworm@sha256:e742a2668255221388004f3a42b6150a2103f5054ab3a4a93ae9e4f01e551c35');
  console.log('Disposable Keycloak and PostgreSQL started; testing HTTPS discovery, login and collaboration.');
  child = spawn(process.execPath, [resolve('node_modules/vitest/vitest.mjs'), 'run', '--project', 'identity'], {
    stdio: 'inherit', env: {...process.env, NODE_EXTRA_CA_CERTS: cert,
      KEYCLOAK_TEST_ISSUER: origin + '/realms/synauta-test',
      TEST_DATABASE_URL: `postgresql://synauta_test:synthetic-db-password-only@${docker('port', db, '5432/tcp')}/synauta_test_identity`}
  });
  process.exitCode = await new Promise((resolve, reject) => {child.on('error', reject); child.on('exit', (code, signal) => resolve(signal ? 1 : code ?? 1));});
} finally {cleanup();}
