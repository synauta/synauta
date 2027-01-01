// SPDX-License-Identifier: AGPL-3.0-only
import * as oidc from 'openid-client';
import type { OidcConfig } from './auth-config.js';
import { DomainError } from './errors.js';

export interface OidcIdentity { issuer: string; subject: string; name: string }
export interface OidcFlow { verifier: string; nonce: string; state: string }
export type IdentityResolver = (identity: OidcIdentity) => Promise<string>;

/** Only operator-configured HTTPS issuer endpoints are used. No token is persisted. */
export class OidcLogin {
  private pending: Promise<oidc.Configuration> | undefined;
  constructor(readonly config: OidcConfig, readonly origin: string, private readonly fetcher: typeof fetch = fetch) {}
  private configuration() {
    this.pending ??= oidc.discovery(new URL(this.config.issuer), this.config.clientId,
      {client_secret: this.config.clientSecret, id_token_signed_response_alg: 'RS256'}, undefined,
      {timeout: 8, [oidc.customFetch]: (url, options) => this.fetcher(url, {
        method: options.method, headers: options.headers, redirect: 'error',
        ...(options.signal ? {signal: options.signal} : {}),
        ...(options.body == null ? {} : {body: options.body as BodyInit})
      })}).then(config => {
        // Keycloak signs ID tokens; verify against its discovered JWKS as well as
        // issuer, audience, expiry, nonce and the browser-bound code/PKCE checks.
        oidc.enableNonRepudiationChecks(config);
        return config;
      }).catch(() => { this.pending = undefined; throw new DomainError('authentication_failed', 401); });
    return this.pending;
  }
  async start(provider: 'github' | 'google', flow: OidcFlow) {
    const config = await this.configuration();
    return oidc.buildAuthorizationUrl(config, {
      redirect_uri: `${this.origin}/auth/oidc/callback`, scope: 'openid profile email',
      code_challenge: await oidc.calculatePKCECodeChallenge(flow.verifier), code_challenge_method: 'S256',
      state: flow.state, nonce: flow.nonce, kc_idp_hint: this.config.providers[provider]
    }).href;
  }
  async finish(url: URL, flow: OidcFlow): Promise<OidcIdentity> {
    const tokens = await oidc.authorizationCodeGrant(await this.configuration(), url, {
      expectedState: flow.state, expectedNonce: flow.nonce, pkceCodeVerifier: flow.verifier, idTokenExpected: true
    });
    const claims = tokens.claims();
    if (!claims || typeof claims.sub !== 'string' || !claims.sub || claims.sub.length > 255) throw new DomainError('authentication_failed', 401);
    const access = claims.resource_access;
    const client = access && typeof access === 'object' ? (access as Record<string, unknown>)[this.config.clientId] : undefined;
    const roles = client && typeof client === 'object' ? (client as Record<string, unknown>).roles : undefined;
    if (!Array.isArray(roles) || !roles.includes(this.config.accessRole)) throw new DomainError('access_not_granted', 403);
    // The account's own name; failing that, its username or email. Never a made-up label.
    const named = [claims.name, claims.preferred_username, claims.email].find(value => typeof value === 'string' && value.trim()) as string | undefined;
    return {issuer: this.config.issuer, subject: claims.sub, name: named ? named.trim().slice(0, 100) : 'Workspace owner'};
  }
}
