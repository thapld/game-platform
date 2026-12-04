import { randomUUID } from 'node:crypto';
import { connectDatabase, databaseUrl } from '@gp/db';
import { users } from '@gp/db/auth';
import { categories, games } from '@gp/db/catalog';
import {
  dailyGameStats, ensureEventsPartition, events, revenueAllocations, revenueImports,
} from '@gp/db/events';
import { playSessions } from '@gp/db/player';
import { studioMembers, studios } from '@gp/db/studio';
import { Queue } from 'bullmq';
import { sql } from 'drizzle-orm';
import { eq, inArray } from 'drizzle-orm';
import Fastify from 'fastify';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { resolveTrustProxy } from '../src/app.js';
import { eventsRoutes } from '../src/events/routes.js';

const { db, close } = connectDatabase(databaseUrl());
const redisUrl = process.env.REDIS_URL ?? 'redis://127.0.0.1:56379';
const origin = 'https://portal.example';
const token = randomUUID().slice(0, 12);
const queuePrefix = `gp-events-test-${token}`;
const previousRevenuePrefix = process.env.REVENUE_QUEUE_PREFIX;

const studioOwnerId = `ev-owner-${token}`;
const outsiderId = `ev-other-${token}`;
const adminId = `ev-admin-${token}`;
const qaId = `ev-qa-${token}`;
const studioAId = `ev-studio-a-${token}`;
const studioBId = `ev-studio-b-${token}`;
const pendingStudioId = `ev-studio-p-${token}`;
const categoryId = `ev-cat-${token}`;
const gameAId = `ev-game-a-${token}`;
const gameBId = `ev-game-b-${token}`;
const refCodeA = `refA-${token}`;
const refCodeB = `refB-${token}`;

const rlSessionId = `rl-sess-${token}`;
const sess1Id = `sess-1-${token}`;
const sess2Id = `sess-2-${token}`;
const sess3Id = `sess-3-${token}`;

const app = Fastify();
app.decorate('db', db);
app.decorate('portalOrigin', origin);
app.decorate('portalUser', async (headers) => {
  const id = headers['x-test-user'];
  if (typeof id !== 'string') return null;
  if (id === studioOwnerId) {
    return { id, username: id, name: 'Owner', email: `${id}@example.test`, role: 'studio', level: 1, xp: 0 };
  }
  if (id === outsiderId) {
    return { id, username: id, name: 'Outsider', email: `${id}@example.test`, role: 'player', level: 1, xp: 0 };
  }
  if (id === adminId) {
    return { id, username: id, name: 'Admin', email: `${id}@example.test`, role: 'admin', level: 1, xp: 0 };
  }
  if (id === qaId) {
    return { id, username: id, name: 'QA', email: `${id}@example.test`, role: 'qa', level: 1, xp: 0 };
  }
  return null;
});

const queue = new Queue<{ importId: string }>('revenue-allocations', {
  prefix: queuePrefix,
  connection: { url: redisUrl, maxRetriesPerRequest: 1 },
});
const createdImportIds: string[] = [];

beforeAll(async () => {
  process.env.REVENUE_QUEUE_PREFIX = queuePrefix;
  await app.register(eventsRoutes, { rateLimitPrefix: queuePrefix, maxAdImpressionsPerMinute: 6 });

  await db.insert(users).values([
    { id: studioOwnerId, name: 'Owner', username: studioOwnerId, email: `${studioOwnerId}@example.test`, role: 'studio' },
    { id: outsiderId, name: 'Outsider', username: outsiderId, email: `${outsiderId}@example.test`, role: 'player' },
    { id: adminId, name: 'Admin', username: adminId, email: `${adminId}@example.test`, role: 'admin' },
    { id: qaId, name: 'QA', username: qaId, email: `${qaId}@example.test`, role: 'qa' },
  ]);

  await db.insert(studios).values([
    { id: studioAId, name: 'Studio Alpha', refCode: refCodeA, status: 'approved' },
    { id: studioBId, name: 'Studio Beta', refCode: refCodeB, status: 'approved' },
    { id: pendingStudioId, name: 'Pending Studio', refCode: `refP-${token}`, status: 'pending' },
  ]);

  await db.insert(studioMembers).values([
    { studioId: studioAId, userId: studioOwnerId },
    { studioId: pendingStudioId, userId: studioOwnerId },
  ]);

  await db.insert(categories).values({ id: categoryId, name: { en: 'Action', vi: 'Hành động' } });
  await db.insert(games).values([
    {
      id: gameAId, slug: gameAId, categoryId, studioId: studioAId, studioName: 'Studio Alpha', status: 'published',
      title: { en: 'Alpha Game', vi: 'Trò chơi Alpha' }, description: { en: 'A', vi: 'A' }, coverUrl: '',
    },
    {
      id: gameBId, slug: gameBId, categoryId, studioId: studioBId, studioName: 'Studio Beta', status: 'published',
      title: { en: 'Beta Game', vi: 'Trò chơi Beta' }, description: { en: 'B', vi: 'B' }, coverUrl: '',
    },
  ]);

  await db.insert(playSessions).values([
    { id: rlSessionId, gameId: gameAId, userId: null },
    { id: sess1Id, gameId: gameAId, userId: outsiderId },
    { id: sess2Id, gameId: gameBId, userId: outsiderId },
    { id: sess3Id, gameId: gameAId, userId: outsiderId },
  ]);
});

afterAll(async () => {
  try {
    if (previousRevenuePrefix === undefined) delete process.env.REVENUE_QUEUE_PREFIX;
    else process.env.REVENUE_QUEUE_PREFIX = previousRevenuePrefix;
    await app.close();
    await queue.obliterate({ force: true }).catch(() => {});
    await queue.close();
    if (createdImportIds.length) {
      await db.delete(revenueImports).where(inArray(revenueImports.id, createdImportIds)).catch(() => {});
    }
    await db.delete(games).where(inArray(games.id, [gameAId, gameBId])).catch(() => {});
    await db.delete(categories).where(eq(categories.id, categoryId)).catch(() => {});
    await db.delete(studios).where(inArray(studios.id, [studioAId, studioBId, pendingStudioId])).catch(() => {});
    await db.delete(users).where(inArray(users.id, [studioOwnerId, outsiderId, adminId, qaId])).catch(() => {});
  } finally {
    await close();
  }
});

test('events table is range-partitioned and daily partition helper routes rows cleanly', async () => {
  const tableKind = await db.execute(sql`SELECT relkind FROM pg_class WHERE relname = 'events'`);
  expect(tableKind[0]?.relkind).toBe('p');

  const partitionName = await ensureEventsPartition(db, '2026-05-12');
  expect(partitionName).toBe('events_20260512');

  const childRes = await db.execute(sql`
    SELECT c.relname
    FROM pg_inherits i
    JOIN pg_class p ON p.oid = i.inhparent
    JOIN pg_class c ON c.oid = i.inhrelid
    WHERE p.relname = 'events' AND c.relname = ${partitionName}
  `);
  expect(childRes).toHaveLength(1);

  await db.insert(events).values({
    id: randomUUID(),
    gameId: gameAId,
    eventType: 'loadingStart',
    trafficSource: 'portal',
    occurredAt: new Date('2026-05-12T10:15:00.000Z'),
    eventDate: '2026-05-12',
  });

  const partitionCount = await db.execute(sql`SELECT count(*)::int AS cnt FROM events_20260512 WHERE game_id = ${gameAId}`);
  expect(partitionCount[0]?.cnt).toBe(1);
});

test('POST /api/events enforces origin, published status, server timestamps, signed referral cookie, and rate limits', async () => {
  const draftGameId = `ev-draft-${token}`;
  await db.insert(games).values({
    id: draftGameId, slug: draftGameId, categoryId, studioId: studioAId, studioName: 'Studio Alpha', status: 'draft',
    title: { en: 'Draft', vi: 'Nháp' }, description: { en: 'D', vi: 'D' }, coverUrl: '',
  });
  try {
    // Missing/wrong origin rejected
    expect((await app.inject({
      method: 'POST', url: '/api/events', payload: { gameId: gameAId, eventType: 'adImpression' },
    })).statusCode).toBe(403);
    expect((await app.inject({
      method: 'POST', url: '/api/events', headers: { origin: `${origin}/evil` },
      payload: { gameId: gameAId, eventType: 'adImpression' },
    })).statusCode).toBe(403);

    // Draft games rejected
    expect((await app.inject({
      method: 'POST', url: '/api/events', headers: { origin },
      payload: { gameId: draftGameId, eventType: 'loadingStart' },
    })).statusCode).toBe(404);

    // Spoofed ref in query/body without signed referral cookie must resolve to portal, and occurredAt cannot back-date
    const spoofed = await app.inject({
      method: 'POST',
      url: `/api/events?ref=${encodeURIComponent(refCodeA)}`,
      headers: { origin },
      payload: { gameId: gameAId, eventType: 'adImpression', ref: refCodeA, occurredAt: '2020-01-01T00:00:00.000Z' },
    });
    expect(spoofed.statusCode).toBe(201);
    const todayUtc = new Date().toISOString().slice(0, 10);
    expect(spoofed.json().events[0].trafficSource).toBe('portal');
    expect(spoofed.json().events[0].eventDate).toBe(todayUtc);

    // Server-signed referral cookie attributes matching studio
    const refRes = await app.inject({
      method: 'POST',
      url: '/api/events/referral',
      headers: { origin },
      payload: { ref: refCodeA },
    });
    expect(refRes.statusCode).toBe(204);
    const setCookie = refRes.headers['set-cookie'];
    const cookieHeader = Array.isArray(setCookie) ? setCookie[0].split(';')[0] : String(setCookie).split(';')[0];

    const attributed = await app.inject({
      method: 'POST',
      url: '/api/events',
      headers: { origin, cookie: cookieHeader },
      payload: { gameId: gameAId, eventType: 'adImpression', sessionId: rlSessionId },
    });
    expect(attributed.statusCode).toBe(201);
    expect(attributed.json().events[0].trafficSource).toBe('studio');

    // Bursting adImpression past Redis rate limit returns 429
    const burst = await app.inject({
      method: 'POST',
      url: '/api/events',
      headers: { origin, cookie: cookieHeader },
      payload: {
        events: Array.from({ length: 6 }, () => ({ gameId: gameAId, eventType: 'adImpression', sessionId: rlSessionId })),
      },
    });
    expect(burst.statusCode).toBe(429);
  } finally {
    await db.delete(games).where(eq(games.id, draftGameId)).catch(() => {});
  }
});

test('POST /api/events validates payload, batches events, and attributes signed ?ref= only to the matching studio', async () => {
  expect((await app.inject({
    method: 'POST', url: '/api/events', headers: { origin }, payload: { gameId: gameAId, eventType: 'invalidEvent' },
  })).statusCode).toBe(400);

  expect((await app.inject({
    method: 'POST', url: '/api/events', headers: { origin }, payload: { gameId: 'missing-game-id', eventType: 'loadingStart' },
  })).statusCode).toBe(404);

  const refRes = await app.inject({
    method: 'POST',
    url: '/api/events/referral',
    headers: { origin },
    payload: { ref: refCodeA },
  });
  expect(refRes.statusCode).toBe(204);
  const cookieHeader = (Array.isArray(refRes.headers['set-cookie']) ? refRes.headers['set-cookie'][0] : String(refRes.headers['set-cookie'])).split(';')[0];

  const batchRes = await app.inject({
    method: 'POST',
    url: '/api/events',
    headers: { origin, cookie: cookieHeader, 'x-test-user': outsiderId },
    payload: {
      events: [
        { gameId: gameAId, eventType: 'loadingStart', sessionId: sess1Id },
        { gameId: gameAId, eventType: 'loadingStop', sessionId: sess1Id },
        { gameId: gameAId, eventType: 'adImpression', sessionId: sess1Id },
        // refCodeA belongs to Studio A, so Game B (Studio B) must resolve to portal!
        { gameId: gameBId, eventType: 'adImpression', sessionId: sess2Id },
        // Spoofed wrong ref in payload does not break or forge attribution
        { gameId: gameAId, eventType: 'gameplayStart', ref: 'wrong-ref', sessionId: sess3Id },
      ],
    },
  });
  expect(batchRes.statusCode).toBe(201);
  const body = batchRes.json() as {
    accepted: number;
    events: { id: string; gameId: string; eventType: string; trafficSource: string }[];
  };
  expect(body.accepted).toBe(5);
  expect(body.events[0].trafficSource).toBe('studio');
  expect(body.events[2].trafficSource).toBe('studio');
  expect(body.events[3].trafficSource).toBe('portal');
  expect(body.events[4].trafficSource).toBe('studio');

  const stored = await db.select().from(events).where(inArray(events.id, body.events.map((e) => e.id)));
  expect(stored).toHaveLength(5);
  expect(stored.find((e) => e.id === body.events[0].id)?.refCode).toBe(refCodeA);
  expect(stored.find((e) => e.id === body.events[3].id)?.refCode).toBeNull();
  expect(stored.find((e) => e.id === body.events[0].id)?.userId).toBe(outsiderId);
});

test('GET /api/studio/:id/analytics requires approved membership and returns load success rate and 50/100 revenue split', async () => {
  expect((await app.inject(`/api/studio/${studioAId}/analytics`)).statusCode).toBe(401);
  expect((await app.inject({
    url: `/api/studio/${studioAId}/analytics`, headers: { 'x-test-user': outsiderId },
  })).statusCode).toBe(404);
  expect((await app.inject({
    url: `/api/studio/${pendingStudioId}/analytics`, headers: { 'x-test-user': studioOwnerId },
  })).statusCode).toBe(403);

  const statDate = '2026-05-14';
  await db.insert(dailyGameStats).values({
    statDate,
    gameId: gameAId,
    plays: 120,
    playsPortal: 80,
    playsStudio: 40,
    uniquePlayers: 95,
    loadsStarted: 100,
    loadsSucceeded: 80,
    gameplayStops: 90,
    happytimeCount: 15,
    adImpressionsPortal: 200,
    adImpressionsStudio: 100,
  });

  const importId = randomUUID();
  createdImportIds.push(importId);
  await db.insert(revenueImports).values({
    id: importId,
    uploadedBy: adminId,
    filename: 'may14.csv',
    csvContent: `${statDate},3000`,
    rows: [{ date: statDate, grossRevenueCents: 3000 }],
    status: 'completed',
    rowCount: 1,
    totalGrossCents: 3000,
    processedAt: new Date(),
  });
  await db.insert(revenueAllocations).values([
    {
      id: randomUUID(),
      importId,
      statDate,
      gameId: gameAId,
      studioId: studioAId,
      trafficSource: 'portal',
      impressions: 200,
      grossCents: 2000,
      shareBps: 5000,
      studioNetCents: 1000,
      portalNetCents: 1000,
    },
    {
      id: randomUUID(),
      importId,
      statDate,
      gameId: gameAId,
      studioId: studioAId,
      trafficSource: 'studio',
      impressions: 100,
      grossCents: 1000,
      shareBps: 10000,
      studioNetCents: 1000,
      portalNetCents: 0,
    },
  ]);

  const res = await app.inject({
    url: `/api/studio/${studioAId}/analytics?from=2026-05-14&to=2026-05-14`,
    headers: { 'x-test-user': studioOwnerId },
  });
  expect(res.statusCode).toBe(200);
  expect(res.headers['cache-control']).toBe('private, no-store');

  const analytics = res.json();
  expect(analytics.studio).toEqual({ id: studioAId, name: 'Studio Alpha', refCode: refCodeA });
  expect(analytics.summary).toMatchObject({
    plays: 120,
    uniquePlayers: 95,
    loadsStarted: 100,
    loadsSucceeded: 80,
    loadSuccessRate: 0.8,
    adImpressionsPortal: 200,
    adImpressionsStudio: 100,
    estimatedRevenueCents: {
      portal: 1000,
      studio: 1000,
      total: 2000,
      portalGrossCents: 2000,
      studioGrossCents: 1000,
    },
  });
  expect(analytics.daily).toHaveLength(1);
  expect(analytics.games).toHaveLength(1);
  expect(analytics.games[0]).toMatchObject({
    gameId: gameAId,
    loadSuccessRate: 0.8,
    portalRevenueCents: 1000,
    studioRevenueCents: 1000,
    totalRevenueCents: 2000,
  });
});

test('POST /api/admin/revenue/import enforces admin role, exact portalOrigin, CSV validation, and BullMQ enqueue', async () => {
  const validCsv = `date,game_id,gross_revenue_cents\n2026-05-15,${gameAId},4500`;

  expect((await app.inject({
    method: 'POST', url: '/api/admin/revenue/import', headers: { origin }, payload: { csv: validCsv },
  })).statusCode).toBe(401);

  expect((await app.inject({
    method: 'POST', url: '/api/admin/revenue/import',
    headers: { origin, 'x-test-user': qaId },
    payload: { csv: validCsv },
  })).statusCode).toBe(403);

  expect((await app.inject({
    method: 'POST', url: '/api/admin/revenue/import',
    headers: { origin: `${origin}/evil`, 'x-test-user': adminId },
    payload: { csv: validCsv },
  })).statusCode).toBe(403);

  expect((await app.inject({
    method: 'POST', url: '/api/admin/revenue/import',
    headers: { origin, 'x-test-user': adminId },
    payload: { csv: 'date,gross_revenue_cents\n2026-02-30,100' },
  })).statusCode).toBe(400);

  expect((await app.inject({
    method: 'POST', url: '/api/admin/revenue/import',
    headers: { origin, 'x-test-user': adminId },
    payload: { csv: 'date,game_id,gross_revenue_cents\n2026-05-15,nonexistent-game,100' },
  })).statusCode).toBe(400);

  const imported = await app.inject({
    method: 'POST',
    url: '/api/admin/revenue/import',
    headers: { origin, 'x-test-user': adminId },
    payload: { filename: 'may-15.csv', csv: validCsv },
  });
  expect(imported.statusCode).toBe(201);
  const imp = imported.json().import as { id: string; status: string; rowCount: number; totalGrossCents: number };
  createdImportIds.push(imp.id);
  expect(imp).toMatchObject({ status: 'pending', rowCount: 1, totalGrossCents: 4500 });

  const job = await queue.getJob(imp.id);
  expect(job).toBeTruthy();
  expect(job?.data).toEqual({ importId: imp.id });

  const listRes = await app.inject({
    url: '/api/admin/revenue/imports',
    headers: { 'x-test-user': adminId },
  });
  expect(listRes.statusCode).toBe(200);
  expect(listRes.json().imports).toContainEqual(expect.objectContaining({ id: imp.id, filename: 'may-15.csv' }));
});

test('POST /api/events rejects unknown/ended/mismatched sessionId and enforces per-IP ceiling behind trusted proxy', async () => {
  const endedSessionId = `ended-${token}`;
  const otherUserSessionId = `other-user-${token}`;
  const validSessA = `valid-a-${token}`;
  const validSessB = `valid-b-${token}`;
  const validSessC = `valid-c-${token}`;
  await db.insert(playSessions).values([
    { id: endedSessionId, gameId: gameAId, userId: null, endedAt: new Date() },
    { id: otherUserSessionId, gameId: gameAId, userId: studioOwnerId },
    { id: validSessA, gameId: gameAId, userId: null },
    { id: validSessB, gameId: gameAId, userId: null },
    { id: validSessC, gameId: gameAId, userId: null },
  ]);

  // Unknown/forged random sessionId is rejected (cannot mint fresh rate-limit buckets)
  for (let i = 0; i < 3; i += 1) {
    const forged = await app.inject({
      method: 'POST',
      url: '/api/events',
      headers: { origin },
      payload: { gameId: gameAId, eventType: 'adImpression', sessionId: randomUUID() },
    });
    expect(forged.statusCode).toBe(404);
  }

  // Ended session is rejected
  const endedRes = await app.inject({
    method: 'POST',
    url: '/api/events',
    headers: { origin },
    payload: { gameId: gameAId, eventType: 'adImpression', sessionId: endedSessionId },
  });
  expect(endedRes.statusCode).toBe(409);

  // Session belonging to another game is rejected
  const mismatchGame = await app.inject({
    method: 'POST',
    url: '/api/events',
    headers: { origin },
    payload: { gameId: gameBId, eventType: 'adImpression', sessionId: validSessA },
  });
  expect(mismatchGame.statusCode).toBe(400);

  // Session belonging to another user is rejected
  const mismatchUser = await app.inject({
    method: 'POST',
    url: '/api/events',
    headers: { origin, 'x-test-user': outsiderId },
    payload: { gameId: gameAId, eventType: 'adImpression', sessionId: otherUserSessionId },
  });
  expect(mismatchUser.statusCode).toBe(403);

  // Per-IP ceiling across distinct valid sessions & independent client IP buckets behind trusted proxy
  const proxyApp = Fastify({ trustProxy: ['loopback', 'uniquelocal'] });
  proxyApp.decorate('db', db);
  proxyApp.decorate('portalOrigin', origin);
  proxyApp.decorate('portalUser', async () => null);
  await proxyApp.register(eventsRoutes, {
    rateLimitPrefix: `${queuePrefix}-proxy`,
    maxAdImpressionsPerMinute: 2,
    maxAdImpressionsPerIpPerMinute: 3,
  });
  try {
    // Same client IP via trusted proxy (203.0.113.10): 2 on validSessA + 1 on validSessB succeed, 2nd on validSessB hits IP ceiling (3)
    for (let i = 0; i < 2; i += 1) {
      expect((await proxyApp.inject({
        method: 'POST',
        url: '/api/events',
        headers: { origin, 'x-forwarded-for': '203.0.113.10' },
        payload: { gameId: gameAId, eventType: 'adImpression', sessionId: validSessA },
      })).statusCode).toBe(201);
    }
    expect((await proxyApp.inject({
      method: 'POST',
      url: '/api/events',
      headers: { origin, 'x-forwarded-for': '203.0.113.10' },
      payload: { gameId: gameAId, eventType: 'adImpression', sessionId: validSessB },
    })).statusCode).toBe(201);
    expect((await proxyApp.inject({
      method: 'POST',
      url: '/api/events',
      headers: { origin, 'x-forwarded-for': '203.0.113.10' },
      payload: { gameId: gameAId, eventType: 'adImpression', sessionId: validSessB },
    })).statusCode).toBe(429);

    // Different client IP behind the same proxy (203.0.113.11) is NOT throttled by 203.0.113.10
    expect((await proxyApp.inject({
      method: 'POST',
      url: '/api/events',
      headers: { origin, 'x-forwarded-for': '203.0.113.11' },
      payload: { gameId: gameAId, eventType: 'adImpression', sessionId: validSessC },
    })).statusCode).toBe(201);

    // Sessionless requests still respect per-IP anon bucket and remain isolated across client IPs
    for (let i = 0; i < 2; i += 1) {
      expect((await proxyApp.inject({
        method: 'POST',
        url: '/api/events',
        headers: { origin, 'x-forwarded-for': '203.0.113.12' },
        payload: { gameId: gameAId, eventType: 'adImpression' },
      })).statusCode).toBe(201);
    }
    expect((await proxyApp.inject({
      method: 'POST',
      url: '/api/events',
      headers: { origin, 'x-forwarded-for': '203.0.113.12' },
      payload: { gameId: gameAId, eventType: 'adImpression' },
    })).statusCode).toBe(429);
    expect((await proxyApp.inject({
      method: 'POST',
      url: '/api/events',
      headers: { origin, 'x-forwarded-for': '203.0.113.13' },
      payload: { gameId: gameAId, eventType: 'adImpression' },
    })).statusCode).toBe(201);
  } finally {
    await proxyApp.close();
  }

  expect(resolveTrustProxy(undefined)).toEqual(['loopback', 'uniquelocal']);
  expect(resolveTrustProxy('true')).toBe(true);
  expect(resolveTrustProxy('false')).toBe(false);
  expect(resolveTrustProxy('10.0.0.1, 172.16.0.0/12')).toEqual(['10.0.0.1', '172.16.0.0/12']);
});
