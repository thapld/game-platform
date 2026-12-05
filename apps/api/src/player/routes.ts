import { randomUUID } from 'node:crypto';
import { users } from '@gp/db/auth';
import { categories, games } from '@gp/db/catalog';
import { achievementsDef, achievementsUser, favorites, likes, playSessions, ratings } from '@gp/db/player';
import { studioMembers } from '@gp/db/studio';
import { and, asc, count, countDistinct, desc, eq, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { hasRole } from '../auth/routes.js';
import {
  AchievementError,
  listGameAchievements,
  progressGameAchievement,
  syncGameAchievements,
  unlockGameAchievement,
} from './achievements.js';
import { createPlayingNowStore } from './redis.js';
import { xpForNextLevel } from './xp.js';

const entityId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/);
const achievementId = entityId;
const achievementProgressValue = z.number().int().min(0).max(1_000_000_000);
const uuidSchema = z.uuid();
const favoriteBody = z.strictObject({ favorited: z.boolean().optional() }).optional();
const likeBody = z.strictObject({ liked: z.boolean().optional() }).optional();
const ratingBody = z.strictObject({ score: z.number().int().min(1).max(5) });
const sessionStartBody = z.strictObject({ gameId: entityId });
const unlockBody = z.strictObject({ gameId: entityId, achievementId });
const progressBody = z.strictObject({ gameId: entityId, achievementId, value: achievementProgressValue });
const gameQuery = z.object({ gameId: entityId });

const MAX_HEARTBEAT_STEP_SECONDS = 120;

class PlayerError extends Error {
  constructor(readonly statusCode: number, message: string) {
    super(message);
  }
}

function parse<T>(schema: z.ZodType<T>, value: unknown, fallbackMessage = 'Invalid input'): T {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  throw new PlayerError(400, issue ? `${issue.path.join('.') || 'Input'}: ${issue.message}` : fallbackMessage);
}

type Params<T extends string> = { Params: Record<T, string> };

export async function playerRoutes(app: FastifyInstance, options: { redisUrl?: string } = {}) {
  const db = app.db;
  const playingNow = createPlayingNowStore(options.redisUrl);

  app.addHook('onClose', async () => playingNow.close());

  app.addHook('onRequest', async (request, reply) => {
    reply.header('cache-control', 'private, no-store');
    if (!['GET', 'HEAD'].includes(request.method) && request.headers.origin !== app.portalOrigin) {
      return reply.code(403).send({ error: 'Invalid origin' });
    }
  });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof PlayerError || error instanceof AchievementError) {
      return reply.code(error.statusCode).send({ error: error.message });
    }
    if (error && typeof error === 'object' && 'statusCode' in error
      && typeof error.statusCode === 'number' && error.statusCode >= 400 && error.statusCode < 500) {
      return reply.code(error.statusCode).send({ error: 'Invalid player request' });
    }
    request.log.error({ err: error }, 'Player request failed');
    return reply.code(500).send({ error: 'Player request failed' });
  });

  async function requireUser(request: FastifyRequest) {
    const user = await app.portalUser(request.headers);
    if (!user) throw new PlayerError(401, 'Sign in required');
    return user;
  }

  async function requirePublishedGame(gameId: string) {
    const [game] = await db
      .select({
        id: games.id,
        slug: games.slug,
        rating: games.rating,
        studioId: games.studioId,
        displayMode: games.displayMode,
        prerollEnabled: games.prerollEnabled,
        rewardedEnabled: games.rewardedEnabled,
      })
      .from(games)
      .where(and(eq(games.id, gameId), eq(games.status, 'published')))
      .limit(1);
    if (!game) throw new PlayerError(404, 'Game not found');
    return game;
  }

  async function ratingSummary(gameId: string) {
    const [summary] = await db
      .select({
        ratingCount: count(),
        ratingAvg: sql<number>`coalesce(round(avg(${ratings.score})::numeric, 1)::float8, 0)`,
      })
      .from(ratings)
      .where(eq(ratings.gameId, gameId));
    return {
      ratingCount: Number(summary?.ratingCount ?? 0),
      ratingAvg: Number(summary?.ratingAvg ?? 0),
    };
  }

  async function safePlayingCount(gameId: string) {
    try {
      return await playingNow.count(gameId);
    } catch {
      return 0;
    }
  }

  app.get('/api/player/profile', async (request) => {
    const sessionUser = await requireUser(request);

    const [[userRow], [sessionStats], [unlockedStats], [totalDefs], favRows, recentRows, achRows] = await Promise.all([
      db
        .select({
          id: users.id,
          name: users.name,
          username: users.username,
          email: users.email,
          image: users.image,
          role: users.role,
          level: users.level,
          xp: users.xp,
          createdAt: users.createdAt,
        })
        .from(users)
        .where(eq(users.id, sessionUser.id))
        .limit(1),
      db
        .select({
          gamesPlayed: countDistinct(playSessions.gameId),
          totalSeconds: sql<number>`coalesce(sum(${playSessions.durationSeconds}), 0)::bigint`,
        })
        .from(playSessions)
        .where(eq(playSessions.userId, sessionUser.id)),
      db
        .select({
          unlockedCount: count(),
        })
        .from(achievementsUser)
        .where(and(eq(achievementsUser.userId, sessionUser.id), eq(achievementsUser.unlocked, true))),
      db
        .select({
          totalCount: count(),
        })
        .from(achievementsDef)
        .innerJoin(games, eq(games.id, achievementsDef.gameId))
        .where(eq(games.status, 'published')),
      db
        .select({
          gameId: games.id,
          slug: games.slug,
          title: games.title,
          shortTitle: games.shortTitle,
          coverUrl: games.coverUrl,
          categoryId: games.categoryId,
          categoryName: categories.name,
          playerCount: games.playerCount,
          rating: games.rating,
          badge: games.badge,
          savedAt: favorites.createdAt,
        })
        .from(favorites)
        .innerJoin(games, and(eq(games.id, favorites.gameId), eq(games.status, 'published')))
        .innerJoin(categories, eq(categories.id, games.categoryId))
        .where(eq(favorites.userId, sessionUser.id))
        .orderBy(desc(favorites.createdAt)),
      db
        .select({
          sessionId: playSessions.id,
          gameId: games.id,
          slug: games.slug,
          title: games.title,
          coverUrl: games.coverUrl,
          startedAt: playSessions.startedAt,
          lastHeartbeatAt: playSessions.lastHeartbeatAt,
          endedAt: playSessions.endedAt,
          durationSeconds: playSessions.durationSeconds,
        })
        .from(playSessions)
        .innerJoin(games, and(eq(games.id, playSessions.gameId), eq(games.status, 'published')))
        .where(eq(playSessions.userId, sessionUser.id))
        .orderBy(desc(playSessions.startedAt))
        .limit(20),
      db
        .select({
          gameId: achievementsDef.gameId,
          gameSlug: games.slug,
          gameTitle: games.title,
          id: achievementsDef.id,
          name: achievementsDef.name,
          description: achievementsDef.description,
          xp: achievementsDef.xp,
          icon: achievementsDef.icon,
          target: achievementsDef.target,
          progress: sql<number>`coalesce(${achievementsUser.progress}, 0)`,
          unlocked: sql<boolean>`coalesce(${achievementsUser.unlocked}, false)`,
          unlockedAt: achievementsUser.unlockedAt,
        })
        .from(achievementsDef)
        .innerJoin(games, and(eq(games.id, achievementsDef.gameId), eq(games.status, 'published')))
        .leftJoin(
          achievementsUser,
          and(
            eq(achievementsUser.gameId, achievementsDef.gameId),
            eq(achievementsUser.achievementId, achievementsDef.id),
            eq(achievementsUser.userId, sessionUser.id),
          ),
        )
        .orderBy(
          desc(sql`coalesce(${achievementsUser.unlocked}, false)`),
          desc(achievementsUser.unlockedAt),
          desc(sql`coalesce(${achievementsUser.progress}, 0)`),
          asc(achievementsDef.position),
          asc(achievementsDef.id),
        ),
    ]);

    if (!userRow) throw new PlayerError(404, 'User not found');

    const achievementsUnlocked = Number(unlockedStats?.unlockedCount ?? 0);
    const achievementsTotal = Math.max(achievementsUnlocked, Number(totalDefs?.totalCount ?? 0));
    const totalSeconds = Number(sessionStats?.totalSeconds ?? 0);
    const playHours = Math.round((totalSeconds / 3600) * 10) / 10;

    return {
      user: {
        id: userRow.id,
        name: userRow.name,
        username: userRow.username,
        email: userRow.email,
        image: userRow.image,
        role: userRow.role,
        createdAt: userRow.createdAt.toISOString(),
      },
      level: userRow.level,
      xp: userRow.xp,
      nextLevelXp: xpForNextLevel(userRow.level),
      stats: {
        gamesPlayed: Number(sessionStats?.gamesPlayed ?? 0),
        achievementsUnlocked,
        achievementsTotal,
        playHours,
      },
      achievements: achRows.map((row) => ({
        ...row,
        progress: Number(row.progress),
        unlocked: Boolean(row.unlocked),
        unlockedAt: row.unlockedAt ? row.unlockedAt.toISOString() : null,
      })),
      favorites: favRows.map((row) => ({
        ...row,
        savedAt: row.savedAt.toISOString(),
      })),
      recentPlays: recentRows.map((row) => ({
        ...row,
        startedAt: row.startedAt.toISOString(),
        lastHeartbeatAt: row.lastHeartbeatAt.toISOString(),
        endedAt: row.endedAt ? row.endedAt.toISOString() : null,
      })),
    };
  });

  app.get<Params<'gameId'>>('/api/player/games/:gameId/actions', async (request) => {
    const gameId = parse(entityId, request.params.gameId);
    await requirePublishedGame(gameId);
    const user = await app.portalUser(request.headers);

    const [[likesSummary], ratingsInfo, playingNowCount, userFav, userLike, userRate] = await Promise.all([
      db.select({ likesCount: count() }).from(likes).where(eq(likes.gameId, gameId)),
      ratingSummary(gameId),
      safePlayingCount(gameId),
      user
        ? db.select({ gameId: favorites.gameId }).from(favorites)
          .where(and(eq(favorites.userId, user.id), eq(favorites.gameId, gameId))).limit(1)
        : Promise.resolve([]),
      user
        ? db.select({ gameId: likes.gameId }).from(likes)
          .where(and(eq(likes.userId, user.id), eq(likes.gameId, gameId))).limit(1)
        : Promise.resolve([]),
      user
        ? db.select({ score: ratings.score }).from(ratings)
          .where(and(eq(ratings.userId, user.id), eq(ratings.gameId, gameId))).limit(1)
        : Promise.resolve([]),
    ]);

    return {
      gameId,
      playingNow: playingNowCount,
      likesCount: Number(likesSummary?.likesCount ?? 0),
      ratingAvg: ratingsInfo.ratingAvg,
      ratingCount: ratingsInfo.ratingCount,
      favorited: userFav.length > 0,
      liked: userLike.length > 0,
      userRating: userRate[0]?.score ?? null,
    };
  });

  app.post<Params<'gameId'>>('/api/player/games/:gameId/favorite', async (request) => {
    const user = await requireUser(request);
    const gameId = parse(entityId, request.params.gameId);
    const body = parse(favoriteBody, request.body);
    await requirePublishedGame(gameId);

    const favorited = await db.transaction(async (tx) => {
      const [existing] = await tx
        .select({ gameId: favorites.gameId })
        .from(favorites)
        .where(and(eq(favorites.userId, user.id), eq(favorites.gameId, gameId)))
        .limit(1);
      const next = body?.favorited ?? !existing;
      if (next && !existing) {
        await tx.insert(favorites).values({ userId: user.id, gameId }).onConflictDoNothing();
      } else if (!next && existing) {
        await tx.delete(favorites).where(and(eq(favorites.userId, user.id), eq(favorites.gameId, gameId)));
      }
      return next;
    });

    return { gameId, favorited };
  });

  app.delete<Params<'gameId'>>('/api/player/games/:gameId/favorite', async (request) => {
    const user = await requireUser(request);
    const gameId = parse(entityId, request.params.gameId);
    await requirePublishedGame(gameId);
    await db.delete(favorites).where(and(eq(favorites.userId, user.id), eq(favorites.gameId, gameId)));
    return { gameId, favorited: false };
  });

  app.post<Params<'gameId'>>('/api/player/games/:gameId/like', async (request) => {
    const user = await requireUser(request);
    const gameId = parse(entityId, request.params.gameId);
    const parsed = parse(likeBody, request.body);
    await requirePublishedGame(gameId);

    const result = await db.transaction(async (tx) => {
      const [existing] = await tx
        .select({ gameId: likes.gameId })
        .from(likes)
        .where(and(eq(likes.userId, user.id), eq(likes.gameId, gameId)))
        .limit(1);
      const next = parsed?.liked ?? !existing;
      if (next && !existing) {
        await tx.insert(likes).values({ userId: user.id, gameId }).onConflictDoNothing();
      } else if (!next && existing) {
        await tx.delete(likes).where(and(eq(likes.userId, user.id), eq(likes.gameId, gameId)));
      }
      const [{ likesCount }] = await tx.select({ likesCount: count() }).from(likes).where(eq(likes.gameId, gameId));
      return { gameId, liked: next, likesCount: Number(likesCount) };
    });

    return result;
  });

  app.put<Params<'gameId'>>('/api/player/games/:gameId/rating', async (request) => {
    const user = await requireUser(request);
    const gameId = parse(entityId, request.params.gameId);
    const { score } = parse(ratingBody, request.body);
    await requirePublishedGame(gameId);

    return db.transaction(async (tx) => {
      const now = new Date();
      await tx
        .insert(ratings)
        .values({ userId: user.id, gameId, score, createdAt: now, updatedAt: now })
        .onConflictDoUpdate({
          target: [ratings.userId, ratings.gameId],
          set: { score, updatedAt: now },
        });
      const [summary] = await tx
        .select({
          ratingCount: count(),
          ratingAvg: sql<number>`coalesce(round(avg(${ratings.score})::numeric, 1)::float8, 0)`,
        })
        .from(ratings)
        .where(eq(ratings.gameId, gameId));
      const ratingCount = Number(summary?.ratingCount ?? 0);
      const ratingAvg = Number(summary?.ratingAvg ?? 0);
      await tx.update(games).set({ rating: ratingAvg, updatedAt: now }).where(eq(games.id, gameId));
      return { gameId, userRating: score, ratingAvg, ratingCount };
    });
  });

  app.delete<Params<'gameId'>>('/api/player/games/:gameId/rating', async (request) => {
    const user = await requireUser(request);
    const gameId = parse(entityId, request.params.gameId);
    await requirePublishedGame(gameId);

    return db.transaction(async (tx) => {
      await tx.delete(ratings).where(and(eq(ratings.userId, user.id), eq(ratings.gameId, gameId)));
      const [summary] = await tx
        .select({
          ratingCount: count(),
          ratingAvg: sql<number>`coalesce(round(avg(${ratings.score})::numeric, 1)::float8, 0)`,
        })
        .from(ratings)
        .where(eq(ratings.gameId, gameId));
      const ratingCount = Number(summary?.ratingCount ?? 0);
      const ratingAvg = Number(summary?.ratingAvg ?? 0);
      await tx.update(games).set({ rating: ratingAvg, updatedAt: new Date() }).where(eq(games.id, gameId));
      return { gameId, userRating: null, ratingAvg, ratingCount };
    });
  });

  app.get<Params<'gameId'>>('/api/player/games/:gameId/playing-now', async (request) => {
    const gameId = parse(entityId, request.params.gameId);
    await requirePublishedGame(gameId);
    return { gameId, playingNow: await playingNow.count(gameId) };
  });

  app.post('/api/player/sessions/start', async (request, reply) => {
    const { gameId } = parse(sessionStartBody, request.body);
    const game = await requirePublishedGame(gameId);
    const user = await app.portalUser(request.headers);
    const sessionId = randomUUID();
    const now = new Date();

    await db.insert(playSessions).values({
      id: sessionId,
      userId: user?.id ?? null,
      gameId,
      startedAt: now,
      lastHeartbeatAt: now,
      durationSeconds: 0,
    });

    const countNow = await playingNow.touch(gameId, sessionId, now.getTime());
    return reply.code(201).send({
      sessionId,
      gameId,
      playingNow: countNow,
      settings: {
        displayMode: game.displayMode,
        prerollEnabled: game.prerollEnabled,
        rewardedEnabled: game.rewardedEnabled,
      },
    });
  });

  app.post<Params<'sessionId'>>('/api/player/sessions/:sessionId/heartbeat', async (request) => {
    const sessionId = parse(uuidSchema, request.params.sessionId, 'Invalid session ID');
    const user = await app.portalUser(request.headers);
    const now = new Date();

    const updated = await db.transaction(async (tx) => {
      const [row] = await tx.select().from(playSessions).where(eq(playSessions.id, sessionId)).for('update');
      if (!row) throw new PlayerError(404, 'Play session not found');
      if (row.userId && row.userId !== user?.id) throw new PlayerError(403, 'Session belongs to another player');
      if (row.endedAt) throw new PlayerError(409, 'Play session already ended');

      const step = Math.min(
        MAX_HEARTBEAT_STEP_SECONDS,
        Math.max(0, Math.floor((now.getTime() - row.lastHeartbeatAt.getTime()) / 1000)),
      );
      const durationSeconds = row.durationSeconds + step;
      const [saved] = await tx
        .update(playSessions)
        .set({ lastHeartbeatAt: now, durationSeconds })
        .where(eq(playSessions.id, sessionId))
        .returning();
      return saved;
    });

    const countNow = await playingNow.touch(updated.gameId, sessionId, now.getTime());
    return {
      sessionId,
      gameId: updated.gameId,
      durationSeconds: updated.durationSeconds,
      playingNow: countNow,
    };
  });

  app.post<Params<'sessionId'>>('/api/player/sessions/:sessionId/end', async (request) => {
    const sessionId = parse(uuidSchema, request.params.sessionId, 'Invalid session ID');
    const user = await app.portalUser(request.headers);
    const now = new Date();

    const ended = await db.transaction(async (tx) => {
      const [row] = await tx.select().from(playSessions).where(eq(playSessions.id, sessionId)).for('update');
      if (!row) throw new PlayerError(404, 'Play session not found');
      if (row.userId && row.userId !== user?.id) throw new PlayerError(403, 'Session belongs to another player');
      if (row.endedAt) return row;

      const step = Math.min(
        MAX_HEARTBEAT_STEP_SECONDS,
        Math.max(0, Math.floor((now.getTime() - row.lastHeartbeatAt.getTime()) / 1000)),
      );
      const durationSeconds = row.durationSeconds + step;
      const [saved] = await tx
        .update(playSessions)
        .set({ lastHeartbeatAt: now, endedAt: now, durationSeconds })
        .where(eq(playSessions.id, sessionId))
        .returning();
      return saved;
    });

    const countNow = await playingNow.leave(ended.gameId, sessionId, now.getTime());
    return {
      sessionId,
      gameId: ended.gameId,
      durationSeconds: ended.durationSeconds,
      endedAt: ended.endedAt?.toISOString() ?? null,
      playingNow: countNow,
    };
  });

  app.get('/api/player/achievements', async (request) => {
    const { gameId } = parse(gameQuery, request.query);
    await requirePublishedGame(gameId);
    const user = await app.portalUser(request.headers);
    const achievements = await listGameAchievements(db, gameId, user?.id ?? null);
    return { gameId, achievements };
  });

  app.get<Params<'gameId'>>('/api/player/games/:gameId/achievements', async (request) => {
    const gameId = parse(entityId, request.params.gameId);
    await requirePublishedGame(gameId);
    const user = await app.portalUser(request.headers);
    const achievements = await listGameAchievements(db, gameId, user?.id ?? null);
    return { gameId, achievements };
  });

  app.post('/api/player/achievements/unlock', async (request) => {
    const user = await requireUser(request);
    const { gameId, achievementId: id } = parse(unlockBody, request.body);
    await requirePublishedGame(gameId);
    return unlockGameAchievement(db, { userId: user.id, gameId, achievementId: id });
  });

  app.post('/api/player/achievements/progress', async (request) => {
    const user = await requireUser(request);
    const { gameId, achievementId: id, value } = parse(progressBody, request.body);
    await requirePublishedGame(gameId);
    return progressGameAchievement(db, { userId: user.id, gameId, achievementId: id, value });
  });

  app.post<Params<'gameId'>>('/api/player/games/:gameId/achievements/sync', async (request) => {
    const user = await requireUser(request);
    const gameId = parse(entityId, request.params.gameId);
    const [game] = await db
      .select({ id: games.id, studioId: games.studioId })
      .from(games)
      .where(eq(games.id, gameId))
      .limit(1);
    if (!game) throw new PlayerError(404, 'Game not found');

    if (!hasRole(user, ['qa', 'admin'])) {
      const [member] = await db
        .select({ studioId: studioMembers.studioId })
        .from(studioMembers)
        .where(and(eq(studioMembers.studioId, game.studioId), eq(studioMembers.userId, user.id)))
        .limit(1);
      if (!member) throw new PlayerError(403, 'Studio or QA access required');
    }

    const synced = await syncGameAchievements(db, gameId);
    return { gameId, count: synced.length };
  });
}
