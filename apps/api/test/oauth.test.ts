import { afterEach, expect, test, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { users } from '@gp/db/auth';
import { buildApp } from '../src/app.js';

const origin = 'http://localhost:3000';
const clientId = 'local-oauth-fixture';
afterEach(() => vi.unstubAllGlobals());

test('Google callback registers a verified account with upstream services mocked', async () => {
  const provider = 'google';
  const email = `oauth-${crypto.randomUUID()}@example.test`;
  const fixtureId = String(Math.floor(Math.random() * 1e12));
  const authorized = { clientId, clientSecret: crypto.randomUUID() };
  const app = buildApp({ auth: { portalOrigin: origin, socialProviders: { [provider]: authorized } } });
  const calls: string[] = [];
  const { privateKey, publicKey } = await generateKeyPair('RS256', { extractable: true });
  const jwk = { ...(await exportJWK(publicKey)), kid: 'mock-google', use: 'sig', alg: 'RS256' };
  let nonce: string | undefined;
  vi.stubGlobal('fetch', async (input: URL | Request | string) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const endpoint = url.origin + decodeURIComponent(url.pathname);
    calls.push(endpoint);
    if (endpoint === 'https://oauth2.googleapis.com/token') {
      const idToken = await new SignJWT({ name: 'OAuth player', email, email_verified: true, nonce })
        .setProtectedHeader({ alg: 'RS256', kid: jwk.kid }).setAudience(clientId).setIssuer('https://accounts.google.com')
        .setIssuedAt().setSubject(fixtureId).setExpirationTime('5m').sign(privateKey);
      return Response.json({ access_token: 'mock-google-access', token_type: 'Bearer', id_token: idToken, expires_in: 300 });
    }
    if (endpoint === 'https://www.googleapis.com/oauth2/v3/certs') return Response.json({ keys: [jwk] });
    throw new Error(`Unexpected OAuth fixture request to ${url.origin}`);
  });
  try {
    const started = await app.inject({
      method: 'POST', url: '/api/auth/sign-in/social', headers: { origin },
      payload: { provider, callbackURL: '/account', disableRedirect: true, requestSignUp: true, additionalData: { ageConfirmed: true } },
    });
    expect(started.statusCode, started.body).toBe(200);
    const authorize = new URL(started.json().url);
    expect(authorize.searchParams.get('redirect_uri')).toBe(`${origin}/api/auth/callback/${provider}`);
    const state = authorize.searchParams.get('state');
    expect(state).toBeTruthy();
    nonce = authorize.searchParams.get('nonce') ?? undefined;
    const cookie = started.cookies.map(({ name, value }) => `${name}=${value}`).join('; ');
    const callback = await app.inject({
      url: `/api/auth/callback/${provider}?${new URLSearchParams({ code: 'fixture-code', state: state! })}`,
      headers: { cookie },
    });
    expect(callback.statusCode, callback.body).toBe(302);
    expect(new URL(callback.headers.location!, origin).href).toBe(`${origin}/account`);
    const sessionCookie = callback.cookies.filter(({ name }) => name.includes('session_token'))
      .map(({ name, value }) => `${name}=${value}`).join('; ');
    expect(sessionCookie).toContain('session_token');
    expect((await app.inject({ url: '/api/player-auth/session', headers: { cookie: sessionCookie } })).json())
      .toMatchObject({ user: { email, role: 'player' } });
    expect(calls).toContain('https://oauth2.googleapis.com/token');
  } finally {
    await app.db.delete(users).where(eq(users.email, email));
    await app.close();
  }
});

test('Discord is unavailable even when credentials are supplied', async () => {
  const credentials = { clientId, clientSecret: crypto.randomUUID() };
  const app = buildApp({ auth: { portalOrigin: origin, socialProviders: { google: credentials, discord: credentials } } });
  try {
    const providers = await app.inject('/api/player-auth/providers');
    expect(providers.json()).toEqual({ google: true });
    const signIn = await app.inject({
      method: 'POST', url: '/api/auth/sign-in/social', headers: { origin },
      payload: { provider: 'discord', callbackURL: '/account', disableRedirect: true },
    });
    expect(signIn.statusCode).toBe(404);
  } finally {
    await app.close();
  }
});
