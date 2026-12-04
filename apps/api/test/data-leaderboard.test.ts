import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import Fastify from 'fastify';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { connectDatabase, databaseUrl } from '@gp/db';
import { users } from '@gp/db/auth';
import { categories, games } from '@gp/db/catalog';
import { leaderboardsDef } from '@gp/db/leaderboard';
import { studioGameDefinitions } from '@gp/db/studio';
import { dataRoutes, MAX_CLOUD_DATA_BYTES } from '../src/data/routes.js';
import { leaderboardRoutes } from '../src/leaderboard/routes.js';
import { createLeaderboardRedis, zsetKey } from '../src/leaderboard/service.js';

const token = randomUUID().slice(0, 12);
const origin = 'https://portal.example';
const categoryId = `lb-cat-${token}`;
const gameA = `lb-game-a-${token}`;
const gameB = `lb-game-b-${token}`;
const playerIds = Array.from({ length: 6 }, (_, idx) => `lb-user-${idx}-${token}`);

const { db, close } = connectDatabase(databaseUrl());
const redisHandle = createLeaderboardRedis();
const app = Fastify();

app.decorate('db', db);
app.decorate('portalOrigin', origin);
app.decorate('portalUser', async (headers) => {
  const id = headers.authorization;
  if (typeof id !== 'string' || !playerIds.includes(id)) return null;
  return { id, username: id, name: `Player ${id.slice(8, 9)}`, email: `${id}@example.test`, role: 'player', level: 1, xp: 0 };
});

await app.register(dataRoutes);
await app.register(leaderboardRoutes);

const headersFor = (userId: string, reqOrigin = origin) => ({ origin: reqOrigin, authorization: userId });

beforeAll(async () => {
  await db.insert(users).values(playerIds.map((id, idx) => ({
    id,
    username: id,
    name: `Player ${idx}`,
    email: `${id}@example.test`,
  })));
  await db.insert(categories).values({ id: categoryId, name: { en: 'Arcade', vi: 'Giải trí' } });
  await db.insert(games).values([
    {
      id: gameA,
      slug: gameA,
      title: { en: 'Score Game', vi: 'Game Điểm' },
      description: { en: 'Desc', vi: 'Mô tả' },
      categoryId,
      coverUrl: '',
      studioId: `studio-${token}`,
      status: 'published',
      liveBuildId: 'b1',
    },
    {
      id: gameB,
      slug: gameB,
      title: { en: 'Other Game', vi: 'Game Khác' },
      description: { en: 'Desc', vi: 'Mô tả' },
      categoryId,
      coverUrl: '',
      studioId: `studio-${token}`,
      status: 'published',
      liveBuildId: 'b1',
    },
  ]);
  await db.insert(leaderboardsDef).values([
    { gameId: gameA, id: 'high', name: { en: 'High Score', vi: 'Điểm cao' }, min: 0, max: 1000, sort: 'desc' },
    { gameId: gameA, id: 'fastest', name: { en: 'Fastest Time', vi: 'Nhanh nhất' }, min: 10, max: 500, sort: 'asc' },
  ]);
  await db.insert(studioGameDefinitions).values({
    gameId: gameB,
    achievements: [],
    leaderboards: [{ id: 'studio-board', name: { en: 'Studio Board', vi: 'Bảng Studio' }, min: 1, max: 100, sort: 'desc' }],
  });
});

afterAll(async () => {
  try {
    const client = await redisHandle.client();
    await client.del(
      zsetKey(gameA, 'high'),
      zsetKey(gameA, 'fastest'),
      zsetKey(gameB, 'studio-board'),
    ).catch(() => {});
  } finally {
    await redisHandle.close();
    await app.close();
    await db.delete(games).where(inArray(games.id, [gameA, gameB])).catch(() => {});
    await db.delete(categories).where(eq(categories.id, categoryId)).catch(() => {});
    await db.delete(users).where(inArray(users.id, playerIds)).catch(() => {});
    await close();
  }
});

test('cloud data enforces auth/origin, KV CRUD isolation, and 1 MB per-(user, game) limit', async () => {
  const user1 = playerIds[0];
  const user2 = playerIds[1];

  expect((await app.inject(`/api/data/${gameA}`)).statusCode).toBe(401);
  expect((await app.inject({
    method: 'PUT',
    url: `/api/data/${gameA}/save`,
    headers: headersFor(user1, 'https://evil.example'),
    payload: { value: 'abc' },
  })).statusCode).toBe(403);

  expect((await app.inject({ url: `/api/data/${gameA}/missing`, headers: { authorization: user1 } })).json())
    .toEqual({ key: 'missing', value: null, exists: false });

  const put1 = await app.inject({
    method: 'PUT',
    url: `/api/data/${gameA}/save`,
    headers: headersFor(user1),
    payload: { value: { level: 3, coins: 42 } },
  });
  expect(put1.statusCode).toBe(200);
  expect(put1.json()).toMatchObject({ key: 'save', value: { level: 3, coins: 42 } });

  const get1 = await app.inject({ url: `/api/data/${gameA}/save`, headers: { authorization: user1 } });
  expect(get1.json()).toEqual({ key: 'save', value: { level: 3, coins: 42 }, exists: true });

  // Isolated per user and per game.
  expect((await app.inject({ url: `/api/data/${gameA}/save`, headers: { authorization: user2 } })).json().exists).toBe(false);
  expect((await app.inject({ url: `/api/data/${gameB}/save`, headers: { authorization: user1 } })).json().exists).toBe(false);

  // Enforce 1 MB limit across keys for (user1, gameA).
  const chunkA = 'x'.repeat(600_000);
  const chunkB = 'y'.repeat(500_000);
  expect((await app.inject({
    method: 'PUT',
    url: `/api/data/${gameA}/bigA`,
    headers: headersFor(user1),
    payload: { value: chunkA },
  })).statusCode).toBe(200);

  // Overwriting bigA with another 600KB value stays under 1 MB.
  expect((await app.inject({
    method: 'PUT',
    url: `/api/data/${gameA}/bigA`,
    headers: headersFor(user1),
    payload: { value: 'z'.repeat(600_000) },
  })).statusCode).toBe(200);

  // Adding bigB pushes total over 1,048,576 bytes -> 413.
  const overLimit = await app.inject({
    method: 'PUT',
    url: `/api/data/${gameA}/bigB`,
    headers: headersFor(user1),
    payload: { value: chunkB },
  });
  expect(overLimit.statusCode).toBe(413);

  // Single key strictly over MAX_CLOUD_DATA_BYTES is rejected.
  const singleTooLarge = await app.inject({
    method: 'PUT',
    url: `/api/data/${gameB}/huge`,
    headers: headersFor(user1),
    payload: { value: 'a'.repeat(MAX_CLOUD_DATA_BYTES) },
  });
  expect(singleTooLarge.statusCode).toBe(413);

  // gameB still has its own 1 MB quota for user1.
  expect((await app.inject({
    method: 'PUT',
    url: `/api/data/${gameB}/bigB`,
    headers: headersFor(user1),
    payload: { value: chunkB },
  })).statusCode).toBe(200);

  // Remove single key, then clear remaining keys.
  const removed = await app.inject({
    method: 'DELETE',
    url: `/api/data/${gameA}/save`,
    headers: headersFor(user1),
  });
  expect(removed.statusCode).toBe(200);
  expect(removed.json()).toEqual({ deleted: true });
  expect((await app.inject({ url: `/api/data/${gameA}/save`, headers: { authorization: user1 } })).json().exists).toBe(false);

  const cleared = await app.inject({
    method: 'DELETE',
    url: `/api/data/${gameA}`,
    headers: headersFor(user1),
  });
  expect(cleared.statusCode).toBe(200);
  expect(cleared.json()).toEqual({ cleared: 1 });
  expect((await app.inject({ url: `/api/data/${gameA}`, headers: { authorization: user1 } })).json())
    .toEqual({ items: {}, totalBytes: 0 });
  // gameB data for user1 was untouched.
  expect((await app.inject({ url: `/api/data/${gameB}/bigB`, headers: { authorization: user1 } })).json().exists).toBe(true);
});

test('leaderboard validates min/max bounds, sorts asc/desc, computes getAround, and caches in Redis', async () => {
  const redis = await redisHandle.client();

  // Out-of-range rejection
  expect((await app.inject({
    method: 'POST',
    url: `/api/leaderboard/${gameA}/high/score`,
    headers: headersFor(playerIds[0]),
    payload: { score: -1 },
  })).statusCode).toBe(400);

  expect((await app.inject({
    method: 'POST',
    url: `/api/leaderboard/${gameA}/high/score`,
    headers: headersFor(playerIds[0]),
    payload: { score: 1001 },
  })).statusCode).toBe(400);

  expect((await app.inject({
    method: 'POST',
    url: `/api/leaderboard/${gameA}/fastest/score`,
    headers: headersFor(playerIds[0]),
    payload: { score: 9 },
  })).statusCode).toBe(400);

  // Auth & origin checks
  expect((await app.inject({
    method: 'POST',
    url: `/api/leaderboard/${gameA}/high/score`,
    headers: headersFor(playerIds[0], 'https://other.example'),
    payload: { score: 100 },
  })).statusCode).toBe(403);
  expect((await app.inject({
    method: 'POST',
    url: `/api/leaderboard/${gameA}/high/score`,
    headers: { origin },
    payload: { score: 100 },
  })).statusCode).toBe(401);
  expect((await app.inject(`/api/leaderboard/${gameA}/high/around`)).statusCode).toBe(401);

  // Submit scores for descending board (keep highest per player)
  const descScores = [100, 500, 300, 200, 400, 1000];
  for (let i = 0; i < playerIds.length; i++) {
    const res = await app.inject({
      method: 'POST',
      url: `/api/leaderboard/${gameA}/high/score`,
      headers: headersFor(playerIds[i]),
      payload: { score: descScores[i] },
    });
    expect(res.statusCode).toBe(200);
  }
  // Submitting a lower score for player 5 does not overwrite 1000.
  const lowerRes = await app.inject({
    method: 'POST',
    url: `/api/leaderboard/${gameA}/high/score`,
    headers: headersFor(playerIds[5]),
    payload: { score: 50 },
  });
  expect(lowerRes.statusCode).toBe(200);
  expect(lowerRes.json().entry.score).toBe(1000);

  // Verify Redis ZSET was populated
  expect(await redis.zrevrange(zsetKey(gameA, 'high'), 0, 2, 'WITHSCORES')).toEqual([
    playerIds[5], '1000',
    playerIds[1], '500',
    playerIds[4], '400',
  ]);

  // Public getTop (desc)
  const topDesc = await app.inject(`/api/leaderboard/${gameA}/high/top?limit=3`);
  expect(topDesc.statusCode).toBe(200);
  expect(topDesc.json().entries).toEqual([
    expect.objectContaining({ rank: 1, userId: playerIds[5], score: 1000 }),
    expect.objectContaining({ rank: 2, userId: playerIds[1], score: 500 }),
    expect.objectContaining({ rank: 3, userId: playerIds[4], score: 400 }),
  ]);

  // getAround centered on rank 4 (playerIds[2], score 300) with radius=1 -> ranks 3, 4, 5
  const aroundDesc = await app.inject({
    url: `/api/leaderboard/${gameA}/high/around?radius=1`,
    headers: { authorization: playerIds[2] },
  });
  expect(aroundDesc.statusCode).toBe(200);
  expect(aroundDesc.json().entries.map((e: { rank: number; score: number }) => [e.rank, e.score])).toEqual([
    [3, 400],
    [4, 300],
    [5, 200],
  ]);

  // Delete Redis cache key -> getTop rehydrates from Postgres automatically
  await redis.del(zsetKey(gameA, 'high'));
  expect(await redis.exists(zsetKey(gameA, 'high'))).toBe(0);
  const rehydrated = await app.inject(`/api/leaderboard/${gameA}/high/top?limit=2`);
  expect(rehydrated.statusCode).toBe(200);
  expect(rehydrated.json().entries.map((e: { userId: string; score: number }) => [e.userId, e.score])).toEqual([
    [playerIds[5], 1000],
    [playerIds[1], 500],
  ]);
  expect(await redis.exists(zsetKey(gameA, 'high'))).toBe(1);

  // Ascending board ('fastest'): lower is better
  const ascScores = [45, 12, 30, 22, 18, 10];
  for (let i = 0; i < playerIds.length; i++) {
    const res = await app.inject({
      method: 'POST',
      url: `/api/leaderboard/${gameA}/fastest/score`,
      headers: headersFor(playerIds[i]),
      payload: { score: ascScores[i] },
    });
    expect(res.statusCode).toBe(200);
  }
  // Submitting a slower time does not worsen best score.
  const slowerRes = await app.inject({
    method: 'POST',
    url: `/api/leaderboard/${gameA}/fastest/score`,
    headers: headersFor(playerIds[5]),
    payload: { score: 99 },
  });
  expect(slowerRes.json().entry.score).toBe(10);

  const topAsc = await app.inject(`/api/leaderboard/${gameA}/fastest/top?limit=3`);
  expect(topAsc.statusCode).toBe(200);
  expect(topAsc.json().entries.map((e: { rank: number; userId: string; score: number }) => [e.rank, e.userId, e.score])).toEqual([
    [1, playerIds[5], 10],
    [2, playerIds[1], 12],
    [3, playerIds[4], 18],
  ]);

  // Studio-declared board fallback sync
  const studioBoards = await app.inject(`/api/leaderboard/${gameB}`);
  expect(studioBoards.statusCode).toBe(200);
  expect(studioBoards.json().boards).toHaveLength(1);
  const studioSubmit = await app.inject({
    method: 'POST',
    url: `/api/leaderboard/${gameB}/studio-board/score`,
    headers: headersFor(playerIds[0]),
    payload: { score: 88 },
  });
  expect(studioSubmit.statusCode).toBe(200);
  expect(studioSubmit.json().entry.score).toBe(88);
});

test('leaderboard falls back cleanly to Postgres when Redis is unavailable', async () => {
  const fallbackApp = Fastify();
  fallbackApp.decorate('db', db);
  fallbackApp.decorate('portalOrigin', origin);
  fallbackApp.decorate('portalUser', async (headers) => {
    const id = headers.authorization;
    if (typeof id !== 'string' || !playerIds.includes(id)) return null;
    return { id, username: id, name: 'Fallback', email: `${id}@example.test`, role: 'player', level: 1, xp: 0 };
  });
  await fallbackApp.register(leaderboardRoutes, {
    getRedis: async () => {
      throw new Error('Redis unavailable');
    },
  });

  try {
    const top = await fallbackApp.inject(`/api/leaderboard/${gameA}/high/top?limit=3`);
    expect(top.statusCode).toBe(200);
    expect(top.json().entries.map((e: { rank: number; score: number }) => [e.rank, e.score])).toEqual([
      [1, 1000],
      [2, 500],
      [3, 400],
    ]);

    const around = await fallbackApp.inject({
      url: `/api/leaderboard/${gameA}/fastest/around?radius=1`,
      headers: { authorization: playerIds[4] },
    });
    expect(around.statusCode).toBe(200);
    expect(around.json().entries.map((e: { rank: number; score: number }) => [e.rank, e.score])).toEqual([
      [2, 12],
      [3, 18],
      [4, 22],
    ]);
  } finally {
    await fallbackApp.close();
  }
});
