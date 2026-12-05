import { randomUUID } from 'node:crypto';
import { connectDatabase, databaseUrl } from '@gp/db';
import { users } from '@gp/db/auth';
import { categories, games } from '@gp/db/catalog';
import { achievementsDef, playSessions } from '@gp/db/player';
import { studioGameDefinitions, studioMembers, studios } from '@gp/db/studio';
import { RedisConnection } from 'bullmq';
import { eq, inArray } from 'drizzle-orm';
import Fastify from 'fastify';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { playerRoutes } from '../src/player/routes.js';
import { PLAYING_NOW_TTL_SECONDS, playingNowKey } from '../src/player/redis.js';
import { applyAchievementXp, xpForNextLevel } from '../src/player/xp.js';

const token = randomUUID().slice(0, 12);
const player1 = `p1-${token}`;
const player2 = `p2-${token}`;
const studioOwner = `so-${token}`;
const studioId = `st-${token}`;
const categoryId = `cat-${token}`;
const game1 = `g1-${token}`;
const game2 = `g2-${token}`;
const draftGame = `gdraft-${token}`;
const origin = 'https://portal.example';
const redisUrl = process.env.REDIS_URL ?? 'redis://127.0.0.1:56379';

const { db, close } = connectDatabase(databaseUrl());
const redisConn = new RedisConnection({ url: redisUrl, maxRetriesPerRequest: null });
const app = Fastify();
app.decorate('db', db);
app.decorate('portalOrigin', origin);
app.decorate('portalUser', async (headers) => {
  const id = headers.authorization;
  if (id !== player1 && id !== player2 && id !== studioOwner) return null;
  const [row] = await db.select().from(users).where(eq(users.id, id)).limit(1);
  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    name: row.name,
    email: row.email,
    role: row.role,
    level: row.level,
    xp: row.xp,
  };
});

const authHeaders = (userId: string) => ({ origin, authorization: userId });

beforeAll(async () => {
  await app.register(playerRoutes, { redisUrl });
  await db.insert(users).values([
    { id: player1, name: 'Minh Khoa', username: player1, email: `${player1}@example.test`, level: 14, xp: 2480 },
    { id: player2, name: 'Second Player', username: player2, email: `${player2}@example.test`, level: 1, xp: 350 },
    { id: studioOwner, name: 'Studio Owner', username: studioOwner, email: `${studioOwner}@example.test`, role: 'studio' },
  ]);
  await db.insert(studios).values({ id: studioId, name: 'Test Studio', refCode: `ref-${token}`, status: 'approved' });
  await db.insert(studioMembers).values({ studioId, userId: studioOwner });
  await db.insert(categories).values({ id: categoryId, name: { en: 'Racing', vi: 'Đua xe' } });
  await db.insert(games).values([
    {
      id: game1,
      slug: game1,
      title: { en: 'Neon Drift', vi: 'Neon Drift' },
      description: { en: 'Drift fast', vi: 'Đua nhanh' },
      categoryId,
      coverUrl: '/catalog-art/11c2bd126a3c.jpg',
      status: 'published',
      liveBuildId: 'b1',
      studioId,
      studioName: 'Test Studio',
    },
    {
      id: game2,
      slug: game2,
      title: { en: 'Block Blast', vi: 'Xếp khối' },
      description: { en: 'Stack blocks', vi: 'Xếp khối' },
      categoryId,
      coverUrl: '/catalog-art/bb5b21036298.jpg',
      status: 'published',
      liveBuildId: 'b2',
      studioId,
      studioName: 'Test Studio',
    },
    {
      id: draftGame,
      slug: draftGame,
      title: { en: 'Draft Game', vi: 'Bản nháp' },
      description: { en: 'Draft', vi: 'Nháp' },
      categoryId,
      coverUrl: '',
      status: 'draft',
      studioId,
      studioName: 'Test Studio',
    },
  ]);
  await db.insert(studioGameDefinitions).values({
    gameId: game1,
    achievements: [
      { id: 'drift-master', name: { en: 'Drift Master', vi: 'Bậc thầy Drift' }, xp: 250 },
      { id: 'speed-demon', name: { en: 'Speed Demon', vi: 'Tốc độ' }, xp: 300 },
    ],
    leaderboards: [],
  });
  await db.insert(achievementsDef).values({
    gameId: game2,
    id: 'combo-20',
    name: { en: 'Combo King', vi: 'Kỷ lục gia' },
    description: { en: 'Reach 20 combo', vi: 'Đạt chuỗi 20 combo' },
    xp: 400,
    target: 20,
    icon: 'extension',
    position: 0,
  });
});

afterAll(async () => {
  try {
    const redis = await redisConn.client;
    await redis.del(playingNowKey(game1), playingNowKey(game2));
  } finally {
    await redisConn.close();
    await app.close();
    await db.delete(games).where(inArray(games.id, [game1, game2, draftGame]));
    await db.delete(categories).where(eq(categories.id, categoryId));
    await db.delete(studios).where(eq(studios.id, studioId));
    await db.delete(users).where(inArray(users.id, [player1, player2, studioOwner]));
    await close();
  }
});

test('xpForNextLevel follows 200 * level + 200 and level-up rolls excess XP across levels', () => {
  expect(xpForNextLevel(1)).toBe(400);
  expect(xpForNextLevel(14)).toBe(3000);
  expect(applyAchievementXp(14, 2480, 250)).toEqual({ level: 14, xp: 2730, nextLevelXp: 3000 });
  expect(applyAchievementXp(14, 2480, 520)).toEqual({ level: 15, xp: 0, nextLevelXp: 3200 });
  expect(applyAchievementXp(1, 350, 500)).toEqual({ level: 2, xp: 450, nextLevelXp: 600 });
});

test('player routes enforce verified session and exact portal origin', async () => {
  expect((await app.inject('/api/player/profile')).statusCode).toBe(401);
  expect((await app.inject({
    method: 'POST',
    url: `/api/player/games/${game1}/favorite`,
    headers: { origin: `${origin}/`, authorization: player1 },
  })).statusCode).toBe(403);
  expect((await app.inject({
    method: 'POST',
    url: `/api/player/games/${game1}/favorite`,
    headers: { origin },
  })).statusCode).toBe(401);
  expect((await app.inject({
    method: 'POST',
    url: `/api/player/games/${draftGame}/favorite`,
    headers: authHeaders(player1),
  })).statusCode).toBe(404);
});

test('favorites, likes, and ratings toggle/upsert accurately and update game rating', async () => {
  const guestView = await app.inject(`/api/player/games/${game1}/actions`);
  expect(guestView.statusCode).toBe(200);
  expect(guestView.json()).toMatchObject({
    gameId: game1,
    likesCount: 0,
    ratingAvg: 0,
    ratingCount: 0,
    favorited: false,
    liked: false,
    userRating: null,
  });

  const fav1 = await app.inject({ method: 'POST', url: `/api/player/games/${game1}/favorite`, headers: authHeaders(player1) });
  expect(fav1.json()).toEqual({ gameId: game1, favorited: true });
  const favToggleOff = await app.inject({ method: 'POST', url: `/api/player/games/${game1}/favorite`, headers: authHeaders(player1) });
  expect(favToggleOff.json()).toEqual({ gameId: game1, favorited: false });
  const favSetOn = await app.inject({
    method: 'POST',
    url: `/api/player/games/${game1}/favorite`,
    headers: authHeaders(player1),
    payload: { favorited: true },
  });
  expect(favSetOn.json()).toEqual({ gameId: game1, favorited: true });

  expect((await app.inject({ method: 'POST', url: `/api/player/games/${game1}/like`, headers: authHeaders(player1) })).json())
    .toEqual({ gameId: game1, liked: true, likesCount: 1 });
  expect((await app.inject({ method: 'POST', url: `/api/player/games/${game1}/like`, headers: authHeaders(player2) })).json())
    .toEqual({ gameId: game1, liked: true, likesCount: 2 });
  expect((await app.inject({ method: 'POST', url: `/api/player/games/${game1}/like`, headers: authHeaders(player1) })).json())
    .toEqual({ gameId: game1, liked: false, likesCount: 1 });

  expect((await app.inject({
    method: 'PUT', url: `/api/player/games/${game1}/rating`, headers: authHeaders(player1), payload: { score: 6 },
  })).statusCode).toBe(400);

  expect((await app.inject({
    method: 'PUT', url: `/api/player/games/${game1}/rating`, headers: authHeaders(player1), payload: { score: 4 },
  })).json()).toEqual({ gameId: game1, userRating: 4, ratingAvg: 4, ratingCount: 1 });

  expect((await app.inject({
    method: 'PUT', url: `/api/player/games/${game1}/rating`, headers: authHeaders(player2), payload: { score: 5 },
  })).json()).toEqual({ gameId: game1, userRating: 5, ratingAvg: 4.5, ratingCount: 2 });

  const player2Actions = await app.inject({
    url: `/api/player/games/${game1}/actions`,
    headers: { authorization: player2 },
  });
  expect(player2Actions.json()).toMatchObject({
    likesCount: 1,
    ratingAvg: 4.5,
    ratingCount: 2,
    favorited: false,
    liked: true,
    userRating: 5,
  });
});

test('play sessions record duration and update Redis playing-now key with 90s TTL', async () => {
  const start1 = await app.inject({
    method: 'POST',
    url: '/api/player/sessions/start',
    headers: authHeaders(player1),
    payload: { gameId: game1 },
  });
  expect(start1.statusCode).toBe(201);
  const { sessionId: s1 } = start1.json() as { sessionId: string };
  expect(start1.json()).toMatchObject({ gameId: game1, playingNow: 1 });

  const redis = await redisConn.client;
  redis.defineCommand('testTtl', { numberOfKeys: 1, lua: "return redis.call('TTL', KEYS[1])" });
  const ttl = Number(await redis.runCommand('testTtl', [playingNowKey(game1)]));
  expect(ttl).toBeGreaterThan(0);
  expect(ttl).toBeLessThanOrEqual(PLAYING_NOW_TTL_SECONDS);

  const guestStart = await app.inject({
    method: 'POST',
    url: '/api/player/sessions/start',
    headers: { origin },
    payload: { gameId: game1 },
  });
  expect(guestStart.statusCode).toBe(201);
  expect(guestStart.json().playingNow).toBe(2);

  // Backdate lastHeartbeatAt by 45s to test server-calculated duration accumulation.
  const backdated = new Date(Date.now() - 45_000);
  await db.update(playSessions)
    .set({ startedAt: backdated, lastHeartbeatAt: backdated })
    .where(eq(playSessions.id, s1));

  // Outsider cannot hijack player1's session.
  expect((await app.inject({
    method: 'POST',
    url: `/api/player/sessions/${s1}/heartbeat`,
    headers: authHeaders(player2),
  })).statusCode).toBe(403);

  const beat = await app.inject({
    method: 'POST',
    url: `/api/player/sessions/${s1}/heartbeat`,
    headers: authHeaders(player1),
  });
  expect(beat.statusCode).toBe(200);
  expect(beat.json().durationSeconds).toBeGreaterThanOrEqual(44);
  expect(beat.json().playingNow).toBe(2);

  const ended = await app.inject({
    method: 'POST',
    url: `/api/player/sessions/${s1}/end`,
    headers: authHeaders(player1),
  });
  expect(ended.statusCode).toBe(200);
  expect(ended.json().playingNow).toBe(1);
  expect(ended.json().endedAt).toBeTruthy();

  expect((await app.inject({
    method: 'POST',
    url: `/api/player/sessions/${s1}/heartbeat`,
    headers: authHeaders(player1),
  })).statusCode).toBe(409);

  // End the guest session too.
  const guestSessionId = guestStart.json().sessionId as string;
  const guestEnded = await app.inject({
    method: 'POST',
    url: `/api/player/sessions/${guestSessionId}/end`,
    headers: { origin },
  });
  expect(guestEnded.json().playingNow).toBe(0);
});

test('achievements sync from studio definitions, unlock idempotently under concurrency, and track progress', async () => {
  // Regular player cannot hit explicit sync endpoint.
  expect((await app.inject({
    method: 'POST',
    url: `/api/player/games/${game1}/achievements/sync`,
    headers: authHeaders(player1),
  })).statusCode).toBe(403);

  // Studio member can sync explicitly, and list/unlock also auto-syncs.
  const synced = await app.inject({
    method: 'POST',
    url: `/api/player/games/${game1}/achievements/sync`,
    headers: authHeaders(studioOwner),
  });
  expect(synced.statusCode).toBe(200);
  expect(synced.json()).toEqual({ gameId: game1, count: 2 });

  const list = await app.inject({
    url: `/api/player/achievements?gameId=${game1}`,
    headers: { authorization: player1 },
  });
  expect(list.statusCode).toBe(200);
  expect(list.json().achievements).toHaveLength(2);

  // Concurrent unlock attempts must award XP exactly once.
  const [r1, r2, r3] = await Promise.all([
    app.inject({
      method: 'POST',
      url: '/api/player/achievements/unlock',
      headers: authHeaders(player1),
      payload: { gameId: game1, achievementId: 'drift-master' },
    }),
    app.inject({
      method: 'POST',
      url: '/api/player/achievements/unlock',
      headers: authHeaders(player1),
      payload: { gameId: game1, achievementId: 'drift-master' },
    }),
    app.inject({
      method: 'POST',
      url: '/api/player/achievements/unlock',
      headers: authHeaders(player1),
      payload: { gameId: game1, achievementId: 'drift-master' },
    }),
  ]);
  const payloads = [r1.json(), r2.json(), r3.json()];
  expect(payloads.filter((item) => item.newlyUnlocked)).toHaveLength(1);
  expect(payloads.reduce((sum, item) => sum + (item.xpAwarded as number), 0)).toBe(250);

  // Player1 started at level 14, 2480 XP -> +250 = 2730 / 3000 XP.
  // Unlocking speed-demon (+300 XP) levels up to level 15 with 30 / 3200 XP.
  const levelUp = await app.inject({
    method: 'POST',
    url: '/api/player/achievements/unlock',
    headers: authHeaders(player1),
    payload: { gameId: game1, achievementId: 'speed-demon' },
  });
  expect(levelUp.statusCode).toBe(200);
  expect(levelUp.json()).toMatchObject({
    id: 'speed-demon',
    unlocked: true,
    newlyUnlocked: true,
    xpAwarded: 300,
    level: 15,
    xp: 30,
    nextLevelXp: 3200,
  });

  // Progress achievement on game2: target 20, XP 400.
  const step1 = await app.inject({
    method: 'POST',
    url: '/api/player/achievements/progress',
    headers: authHeaders(player1),
    payload: { gameId: game2, achievementId: 'combo-20', value: 15 },
  });
  expect(step1.json()).toMatchObject({
    id: 'combo-20',
    progress: 15,
    unlocked: false,
    newlyUnlocked: false,
    xpAwarded: 0,
  });

  // Regression in value keeps monotonic progress 15.
  const stepBack = await app.inject({
    method: 'POST',
    url: '/api/player/achievements/progress',
    headers: authHeaders(player1),
    payload: { gameId: game2, achievementId: 'combo-20', value: 6 },
  });
  expect(stepBack.json().progress).toBe(15);

  // Reaching target unlocks and awards 400 XP once.
  const complete = await app.inject({
    method: 'POST',
    url: '/api/player/achievements/progress',
    headers: authHeaders(player1),
    payload: { gameId: game2, achievementId: 'combo-20', value: 20 },
  });
  expect(complete.json()).toMatchObject({
    id: 'combo-20',
    progress: 20,
    unlocked: true,
    newlyUnlocked: true,
    xpAwarded: 400,
    level: 15,
    xp: 430,
    nextLevelXp: 3200,
  });
});

test('GET /api/player/profile returns user identity, XP/level, stats, achievements, favorites, and recentPlays', async () => {
  const res = await app.inject({
    url: '/api/player/profile',
    headers: { authorization: player1 },
  });
  expect(res.statusCode).toBe(200);
  const profile = res.json();
  expect(profile.user).toMatchObject({
    id: player1,
    name: 'Minh Khoa',
    username: player1,
  });
  expect(profile.level).toBe(15);
  expect(profile.xp).toBe(430);
  expect(profile.nextLevelXp).toBe(3200);
  expect(profile.stats.gamesPlayed).toBe(1);
  expect(profile.stats.achievementsUnlocked).toBe(3);
  expect(profile.stats.achievementsTotal).toBeGreaterThanOrEqual(3);
  expect(profile.favorites).toHaveLength(1);
  expect(profile.favorites[0]).toMatchObject({ gameId: game1, slug: game1 });
  expect(profile.recentPlays).toHaveLength(1);
  expect(profile.recentPlays[0]).toMatchObject({ gameId: game1, slug: game1 });
  expect(profile.achievements.filter((a: { unlocked: boolean }) => a.unlocked)).toHaveLength(3);
});

test('POST /api/player/sessions/start returns live playback settings and rejects draft or archived games', async () => {
  const defaultRes = await app.inject({
    method: 'POST',
    url: '/api/player/sessions/start',
    headers: { origin },
    payload: { gameId: game1 },
  });
  expect(defaultRes.statusCode).toBe(201);
  expect(defaultRes.json().settings).toEqual({
    displayMode: 'landscape',
    prerollEnabled: true,
    rewardedEnabled: true,
  });

  await db.update(games).set({
    displayMode: 'portrait',
    prerollEnabled: false,
    rewardedEnabled: false,
  }).where(eq(games.id, game1));

  const updatedRes = await app.inject({
    method: 'POST',
    url: '/api/player/sessions/start',
    headers: { origin },
    payload: { gameId: game1 },
  });
  expect(updatedRes.statusCode).toBe(201);
  expect(updatedRes.json().settings).toEqual({
    displayMode: 'portrait',
    prerollEnabled: false,
    rewardedEnabled: false,
  });

  expect((await app.inject({
    method: 'POST',
    url: '/api/player/sessions/start',
    headers: { origin },
    payload: { gameId: draftGame },
  })).statusCode).toBe(404);

  await db.update(games).set({ status: 'archived' }).where(eq(games.id, game2));
  expect((await app.inject({
    method: 'POST',
    url: '/api/player/sessions/start',
    headers: { origin },
    payload: { gameId: game2 },
  })).statusCode).toBe(404);
});
