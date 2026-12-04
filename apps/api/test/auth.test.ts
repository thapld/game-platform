import { afterAll, expect, test } from 'vitest';
import { createLocalJWKSet, jwtVerify } from 'jose';
import { eq } from 'drizzle-orm';
import { users } from '@gp/db/auth';
import { categories, games } from '@gp/db/catalog';
import { hasRole } from '../src/auth/routes.js';
import { buildApp } from '../src/app.js';

const origin = 'http://localhost:3000';
const letters = new Map<string, string>();
const app = buildApp({
  auth: { portalOrigin: origin, mail: async ({ kind, to, url }) => { letters.set(`${kind}:${to}`, url); } },
});
const email = `player-${crypto.randomUUID()}@example.test`;
const gameId = `test-${crypto.randomUUID()}`;
const password = `local-test-${crypto.randomUUID()}`;
const body = { email, password, name: 'Test player' };

const post = (url: string, payload: object, cookie?: string) => app.inject({
  method: 'POST', url, payload, headers: { origin, ...(cookie && { cookie }) },
});

afterAll(async () => {
  try {
    await app.db.delete(users).where(eq(users.email, email));
    await app.db.delete(games).where(eq(games.id, gameId));
    await app.db.delete(categories).where(eq(categories.id, gameId));
  } finally {
    await app.close();
  }
});

test('verified email sessions receive game-scoped tokens and password reset revokes sessions', async () => {
  await app.db.insert(categories).values({ id: gameId, name: { en: 'Test', vi: 'Test' } });
  await app.db.insert(games).values({
    id: gameId, slug: gameId, categoryId: gameId, studioId: 'test',
    title: { en: 'Test', vi: 'Test' }, description: { en: 'Test', vi: 'Test' },
    coverUrl: '', status: 'published', liveBuildId: 'demo',
  });

  const signUp = await post('/api/auth/sign-up/email', { ...body, ageConfirmed: true, role: 'admin', callbackURL: '/login' });
  expect(signUp.statusCode, signUp.body).toBe(200);
  expect((await post('/api/auth/sign-in/email', { email, password })).statusCode).toBe(403);
  const verification = new URL(letters.get(`verify:${email}`)!);
  expect(verification.origin).toBe(origin);
  expect((await app.inject(verification.pathname + verification.search)).statusCode).toBe(302);

  const login = await post('/api/auth/sign-in/email', { email, password });
  expect(login.statusCode, login.body).toBe(200);
  const cookie = login.cookies.map(({ name, value }) => `${name}=${value}`).join('; ');
  expect(cookie).toContain('session_token');
  const account = await app.inject({ url: '/api/player-auth/session', headers: { cookie } });
  expect(account.json()).toMatchObject({ user: { role: 'player', xp: 0, level: 1 } });
  expect(account.headers['cache-control']).toContain('no-store');
  expect(hasRole(account.json().user, ['player'])).toBe(true);
  expect(hasRole(account.json().user, ['studio', 'qa', 'admin'])).toBe(false);
  expect((await app.inject({
    method: 'POST', url: '/api/player-auth/game-token', headers: { cookie }, payload: { gameId },
  })).statusCode).toBe(403);

  expect((await post('/api/player-auth/game-token', { gameId })).statusCode).toBe(401);
  expect((await post('/api/player-auth/game-token', { gameId: 'unknown' }, cookie)).statusCode).toBe(404);
  const issued = await post('/api/player-auth/game-token', { gameId }, cookie);
  expect(issued.statusCode, issued.body).toBe(200);
  const publicKeys = (await app.inject('/.well-known/jwks.json')).json();
  expect(publicKeys.keys[0]).not.toHaveProperty('d');
  const keys = createLocalJWKSet(publicKeys);
  const options = { issuer: origin, audience: gameId, algorithms: ['RS256'], typ: 'gp-game+jwt' };
  const decoded = await jwtVerify(issued.json().token, keys, options);
  expect(decoded.payload.exp! - decoded.payload.iat!).toBe(3600);
  await expect(jwtVerify(issued.json().token, keys, { ...options, audience: 'other-game' })).rejects.toThrow('aud');

  expect((await post('/api/auth/request-password-reset', { email, redirectTo: '/reset-password' })).statusCode).toBe(200);
  const reset = new URL(letters.get(`reset:${email}`)!);
  const forwarded = await app.inject(reset.pathname + reset.search);
  const resetToken = new URL(forwarded.headers.location!, origin).searchParams.get('token');
  const newPassword = `changed-${crypto.randomUUID()}`;
  expect((await post('/api/auth/reset-password', { token: resetToken, newPassword })).statusCode).toBe(200);
  expect((await post('/api/player-auth/game-token', { gameId }, cookie)).statusCode).toBe(401);
  const signedIn = await post('/api/auth/sign-in/email', { email, password: newPassword });
  expect(signedIn.statusCode).toBe(200);
  const currentCookie = signedIn.cookies.map(({ name, value }) => `${name}=${value}`).join('; ');
  const exported = await app.inject({ url: '/api/player-auth/export', headers: { cookie: currentCookie } });
  expect(exported.statusCode).toBe(200);
  expect(exported.headers['content-disposition']).toContain('attachment');
  expect(exported.json()).toMatchObject({ profile: { email }, consents: [{ kind: 'age-13' }] });
  expect(exported.body).not.toContain('password');
  expect(exported.body).not.toContain('accessToken');
  expect((await post('/api/player-auth/delete', { confirm: true }, currentCookie)).statusCode).toBe(204);
  expect((await app.inject({ url: '/api/player-auth/session', headers: { cookie: currentCookie } })).json()).toEqual({ user: null });
  expect((await app.inject({
    method: 'POST', url: '/api/auth/sign-in/email', headers: { origin },
    remoteAddress: '192.0.2.10', payload: { email, password: newPassword },
  })).statusCode).toBe(403);
  expect(await app.db.select({ id: users.id }).from(users).where(eq(users.email, email))).toHaveLength(1);
});

test('email registration requires explicit age confirmation', async () => {
  const response = await post('/api/auth/sign-up/email', { ...body, ageConfirmed: false });
  expect(response.statusCode).toBe(400);
  expect(response.json()).toMatchObject({ code: 'AGE_CONFIRMATION_REQUIRED' });
});
