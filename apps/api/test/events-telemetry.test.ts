import { randomUUID } from 'node:crypto';
import { connectDatabase, databaseUrl } from '@gp/db';
import { users } from '@gp/db/auth';
import { categories, games } from '@gp/db/catalog';
import { ensureEventsPartition, events } from '@gp/db/events';
import { playSessions } from '@gp/db/player';
import { studioMembers, studios } from '@gp/db/studio';
import { eq, inArray } from 'drizzle-orm';
import Fastify from 'fastify';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { eventsRoutes } from '../src/events/routes.js';

const { db, close } = connectDatabase(databaseUrl());
const origin = 'https://portal.example';
const token = randomUUID().slice(0, 12);
const ownerId = `tl-owner-${token}`;
const studioId = `tl-studio-${token}`;
const otherStudioId = `tl-studio-o-${token}`;
const categoryId = `tl-cat-${token}`;
const gameId = `tl-game-${token}`;
const otherGameId = `tl-game-o-${token}`;

const app = Fastify();
app.decorate('db', db);
app.decorate('portalOrigin', origin);
app.decorate('portalUser', async (headers) => {
  const id = headers['x-test-user'];
  return id === ownerId
    ? { id, username: id, name: 'Owner', email: `${id}@example.test`, role: 'studio', level: 1, xp: 0 }
    : null;
});

async function newSession(id = `tl-sess-${randomUUID()}`) {
  await db.insert(playSessions).values({ id, gameId, userId: null });
  return id;
}

function post(payload: unknown, headers: Record<string, string> = {}) {
  return app.inject({ method: 'POST', url: '/api/events', headers: { origin, ...headers }, payload: payload as object });
}

beforeAll(async () => {
  await app.register(eventsRoutes, { rateLimitPrefix: `gp-telemetry-test-${token}` });
  await db.insert(users).values({ id: ownerId, name: 'Owner', username: ownerId, email: `${ownerId}@example.test`, role: 'studio' });
  await db.insert(studios).values([
    { id: studioId, name: 'Telemetry Studio', refCode: `tl-ref-${token}`, status: 'approved' },
    { id: otherStudioId, name: 'Other Studio', refCode: `tl-ref-o-${token}`, status: 'approved' },
  ]);
  await db.insert(studioMembers).values({ studioId, userId: ownerId });
  await db.insert(categories).values({ id: categoryId, name: { en: 'Action', vi: 'Hành động' } });
  await db.insert(games).values([
    {
      id: gameId, slug: gameId, categoryId, studioId, studioName: 'Telemetry Studio', status: 'published',
      title: { en: 'Telemetry Game', vi: 'Trò chơi đo đạc' }, description: { en: 'T', vi: 'T' }, coverUrl: '',
    },
    {
      id: otherGameId, slug: otherGameId, categoryId, studioId: otherStudioId, studioName: 'Other Studio', status: 'published',
      title: { en: 'Other Game', vi: 'Trò chơi khác' }, description: { en: 'O', vi: 'O' }, coverUrl: '',
    },
  ]);
});

afterAll(async () => {
  try {
    await app.close();
    await db.delete(games).where(inArray(games.id, [gameId, otherGameId])).catch(() => {});
    await db.delete(categories).where(eq(categories.id, categoryId)).catch(() => {});
    await db.delete(studios).where(inArray(studios.id, [studioId, otherStudioId])).catch(() => {});
    await db.delete(users).where(eq(users.id, ownerId)).catch(() => {});
  } finally {
    await close();
  }
});

test('POST /api/events stores game error reports in the events table with bounded metadata', async () => {
  const sessionId = await newSession();
  const metadata = {
    kind: 'error', message: 'm'.repeat(500), source: 'https://g-1.games.example/main.js', line: 4, col: 9, stack: 's'.repeat(2_000),
  };
  const accepted = await post({ gameId, eventType: 'error', sessionId, metadata });
  expect(accepted.statusCode).toBe(201);
  const [stored] = await db.select().from(events).where(eq(events.id, accepted.json().events[0].id));
  expect(stored).toMatchObject({ gameId, sessionId, eventType: 'error', metadata });

  const rejection = { gameId, eventType: 'unhandledrejection' };
  for (const payload of [
    { gameId, eventType: 'error' },
    { gameId, eventType: 'error', metadata: { kind: 'error', message: 'm'.repeat(501) } },
    { gameId, eventType: 'error', metadata: { kind: 'error', message: 'x', stack: 's'.repeat(2_001) } },
    { gameId, eventType: 'error', metadata: { kind: 'error', message: 'x', line: -1 } },
    { gameId, eventType: 'error', metadata: { kind: 'error', message: 'x', cookie: 'secret' } },
    { gameId, eventType: 'error', metadata: { kind: 'other', message: 'x' } },
    rejection,
    { gameId, eventType: 'launch' },
    { gameId, eventType: 'launch', metadata: { ms: -5 } },
    { gameId, eventType: 'launch', metadata: { ms: 1.5 } },
    { gameId, eventType: 'launch', metadata: { ms: 3_600_001 } },
    { gameId, eventType: 'launch', metadata: { ms: 10, extra: 'x' } },
  ]) {
    expect((await post(payload)).statusCode, JSON.stringify(payload).slice(0, 120)).toBe(400);
  }
});

test('POST /api/events caps error reports at 10 per minute per session and per IP', async () => {
  const sessionId = await newSession();
  const error = { gameId, eventType: 'error', sessionId, metadata: { kind: 'unhandledrejection', message: 'boom' } };
  expect((await post({ events: Array.from({ length: 9 }, () => error) })).statusCode).toBe(201);
  expect((await post(error)).statusCode).toBe(201);
  const capped = await post(error);
  expect(capped.statusCode).toBe(429);
  expect(capped.json().error).toBe('Error event rate limit exceeded');
  // Other event types in the same session are not affected by the error cap.
  expect((await post({ gameId, eventType: 'loadingStart', sessionId })).statusCode).toBe(201);

  const proxyApp = Fastify({ trustProxy: ['loopback'] });
  proxyApp.decorate('db', db);
  proxyApp.decorate('portalOrigin', origin);
  proxyApp.decorate('portalUser', async () => null);
  await proxyApp.register(eventsRoutes, {
    rateLimitPrefix: `gp-telemetry-ip-${token}`, maxErrorEventsPerMinute: 2, maxErrorEventsPerIpPerMinute: 3,
  });
  try {
    const sessions = [await newSession(), await newSession()];
    const send = (session: string, ip: string) => proxyApp.inject({
      method: 'POST', url: '/api/events', headers: { origin, 'x-forwarded-for': ip },
      payload: { gameId, eventType: 'error', sessionId: session, metadata: { kind: 'error', message: 'x' } },
    });
    expect((await send(sessions[0], '203.0.113.20')).statusCode).toBe(201);
    expect((await send(sessions[0], '203.0.113.20')).statusCode).toBe(201);
    expect((await send(sessions[0], '203.0.113.20')).statusCode).toBe(429);
    expect((await send(sessions[1], '203.0.113.21')).statusCode).toBe(201);
    const proxyIpSessions = [await newSession(), await newSession()];
    expect((await send(proxyIpSessions[0], '203.0.113.22')).statusCode).toBe(201);
    expect((await send(proxyIpSessions[0], '203.0.113.22')).statusCode).toBe(201);
    expect((await send(proxyIpSessions[1], '203.0.113.22')).statusCode).toBe(201);
    // Fourth error from the same IP exceeds the per-IP ceiling even on a fresh session.
    expect((await send(proxyIpSessions[1], '203.0.113.22')).statusCode).toBe(429);
  } finally {
    await proxyApp.close();
  }
});

test('GET /api/studio/:id/analytics averages launch time per game, per day, and overall', async () => {
  const days = ['2026-06-20', '2026-06-21', '2026-06-25'];
  for (const day of days) await ensureEventsPartition(db, day);
  const row = (game: string, eventDate: string, eventType: 'launch' | 'error', metadata: Record<string, unknown>) => ({
    id: randomUUID(), gameId: game, eventType, metadata, eventDate, occurredAt: new Date(`${eventDate}T12:00:00.000Z`),
  });
  await db.insert(events).values([
    row(gameId, '2026-06-20', 'launch', { ms: 1_000 }),
    row(gameId, '2026-06-20', 'launch', { ms: 2_001 }),
    row(gameId, '2026-06-21', 'launch', { ms: 3_000 }),
    row(gameId, '2026-06-21', 'error', { kind: 'error', message: 'not a launch', ms: 99_999 }),
    row(gameId, '2026-06-25', 'launch', { ms: 60_000 }),
    row(otherGameId, '2026-06-20', 'launch', { ms: 50_000 }),
  ]);

  const res = await app.inject({
    url: `/api/studio/${studioId}/analytics?from=2026-06-20&to=2026-06-21`, headers: { 'x-test-user': ownerId },
  });
  expect(res.statusCode).toBe(200);
  const analytics = res.json();
  expect(analytics.summary).toMatchObject({ launches: 3, averageLaunchMs: 2_000, loadSuccessRate: null });
  expect(analytics.games).toEqual([expect.objectContaining({ gameId, launches: 3, averageLaunchMs: 2_000 })]);
  expect(analytics.games[0]).not.toHaveProperty('launchMsTotal');
  expect(analytics.daily).toEqual([
    expect.objectContaining({ date: '2026-06-20', launches: 2, averageLaunchMs: 1_501 }),
    expect.objectContaining({ date: '2026-06-21', launches: 1, averageLaunchMs: 3_000 }),
  ]);

  const empty = await app.inject({
    url: `/api/studio/${studioId}/analytics?from=2026-06-22&to=2026-06-24`, headers: { 'x-test-user': ownerId },
  });
  expect(empty.json().summary).toMatchObject({ launches: 0, averageLaunchMs: null });
  expect(empty.json().games[0]).toMatchObject({ launches: 0, averageLaunchMs: null });
});

test('launch events posted through ingest feed the same-day launch average', async () => {
  const sessionId = await newSession();
  const today = new Date().toISOString().slice(0, 10);
  expect((await post({ gameId, eventType: 'launch', sessionId, metadata: { ms: 4_200 } })).statusCode).toBe(201);
  expect((await post({ gameId, eventType: 'launch', metadata: { ms: 1_800 } })).statusCode).toBe(201);
  const res = await app.inject({
    url: `/api/studio/${studioId}/analytics?from=${today}&to=${today}`, headers: { 'x-test-user': ownerId },
  });
  expect(res.json().summary).toMatchObject({ launches: 2, averageLaunchMs: 3_000 });
});
