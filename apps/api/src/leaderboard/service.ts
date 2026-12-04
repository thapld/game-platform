import { RedisConnection } from 'bullmq';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { connectDatabase } from '@gp/db';
import { users } from '@gp/db/auth';
import type { LocalizedText } from '@gp/db/catalog';
import { leaderboardsDef, scores, type LeaderboardSort } from '@gp/db/leaderboard';
import { studioGameDefinitions } from '@gp/db/studio';

export type Database = ReturnType<typeof connectDatabase>['db'];

export interface LeaderboardRedis {
  exists(...keys: string[]): Promise<number>;
  zadd(key: string, ...args: (string | number)[]): Promise<number | string>;
  zrange(key: string, start: number, stop: number, withScores: 'WITHSCORES'): Promise<string[]>;
  zrevrange(key: string, start: number, stop: number, withScores: 'WITHSCORES'): Promise<string[]>;
  zrank(key: string, member: string): Promise<number | null>;
  zrevrank(key: string, member: string): Promise<number | null>;
  del(...keys: string[]): Promise<number>;
  pipeline(): {
    zadd(key: string, ...args: (string | number)[]): unknown;
    exec(): Promise<unknown>;
  };
}

export interface BoardDefinition {
  gameId: string;
  id: string;
  name: LocalizedText;
  min: number;
  max: number;
  sort: LeaderboardSort;
}

export interface RankedScoreEntry {
  rank: number;
  userId: string;
  username: string;
  name: string;
  score: number;
}

export class LeaderboardError extends Error {
  constructor(message: string, readonly statusCode: number) {
    super(message);
  }
}

export function zsetKey(gameId: string, boardId: string) {
  return `gp:lb:${gameId}:${boardId}`;
}

export function createLeaderboardRedis(url = process.env.REDIS_URL ?? 'redis://127.0.0.1:56379') {
  let connection: RedisConnection | undefined;
  let wired = false;
  return {
    async client(): Promise<LeaderboardRedis> {
      if (!connection) {
        connection = new RedisConnection({
          url,
          maxRetriesPerRequest: null,
          connectTimeout: 2_000,
          commandTimeout: 2_000,
          lazyConnect: true,
          retryStrategy: () => null,
        });
        connection.on('error', () => {});
      }
      const client = await connection.client;
      if (!wired) {
        wired = true;
        client.on('error', () => {});
      }
      return client as unknown as LeaderboardRedis;
    },
    async close() {
      const current = connection;
      connection = undefined;
      if (current) await current.close().catch(() => {});
    },
  };
}

export async function listBoards(db: Database, gameId: string): Promise<BoardDefinition[]> {
  const [defined, [studioDefs]] = await Promise.all([
    db.select({
      gameId: leaderboardsDef.gameId,
      id: leaderboardsDef.id,
      name: leaderboardsDef.name,
      min: leaderboardsDef.min,
      max: leaderboardsDef.max,
      sort: leaderboardsDef.sort,
    }).from(leaderboardsDef).where(eq(leaderboardsDef.gameId, gameId)),
    db.select({ leaderboards: studioGameDefinitions.leaderboards })
      .from(studioGameDefinitions)
      .where(eq(studioGameDefinitions.gameId, gameId))
      .limit(1),
  ]);

  const byId = new Map<string, BoardDefinition>();
  for (const board of defined) byId.set(board.id, board);
  for (const board of studioDefs?.leaderboards ?? []) {
    if (!byId.has(board.id)) {
      byId.set(board.id, { gameId, ...board });
    }
  }
  return Array.from(byId.values());
}

export async function findBoard(db: Database, gameId: string, boardId: string): Promise<BoardDefinition | null> {
  const [row] = await db.select({
    gameId: leaderboardsDef.gameId,
    id: leaderboardsDef.id,
    name: leaderboardsDef.name,
    min: leaderboardsDef.min,
    max: leaderboardsDef.max,
    sort: leaderboardsDef.sort,
  }).from(leaderboardsDef)
    .where(and(eq(leaderboardsDef.gameId, gameId), eq(leaderboardsDef.id, boardId)))
    .limit(1);
  if (row) return row;

  const [studioDefs] = await db.select({ leaderboards: studioGameDefinitions.leaderboards })
    .from(studioGameDefinitions)
    .where(eq(studioGameDefinitions.gameId, gameId))
    .limit(1);
  const declared = studioDefs?.leaderboards.find((item) => item.id === boardId);
  if (!declared) return null;

  await db.insert(leaderboardsDef)
    .values({ gameId, id: declared.id, name: declared.name, min: declared.min, max: declared.max, sort: declared.sort })
    .onConflictDoNothing();
  return { gameId, ...declared };
}

async function hydrateUsers(db: Database, items: Array<{ rank: number; userId: string; score: number }>): Promise<RankedScoreEntry[]> {
  if (items.length === 0) return [];
  const userIds = Array.from(new Set(items.map((item) => item.userId)));
  const rows = await db.select({ id: users.id, username: users.username, name: users.name })
    .from(users)
    .where(inArray(users.id, userIds));
  const byId = new Map(rows.map((user) => [user.id, user]));
  return items.map((item) => {
    const profile = byId.get(item.userId);
    return {
      rank: item.rank,
      userId: item.userId,
      username: profile?.username ?? item.userId,
      name: profile?.name ?? profile?.username ?? item.userId,
      score: item.score,
    };
  });
}

function parseZsetWithScores(raw: string[], startRank: number) {
  const entries: Array<{ rank: number; userId: string; score: number }> = [];
  for (let i = 0; i + 1 < raw.length; i += 2) {
    entries.push({
      rank: startRank + (i / 2),
      userId: raw[i],
      score: Number(raw[i + 1]),
    });
  }
  return entries;
}

async function ensureRedisHydrated(
  db: Database,
  redis: LeaderboardRedis,
  gameId: string,
  boardId: string,
  sort: LeaderboardSort,
) {
  const key = zsetKey(gameId, boardId);
  if ((await redis.exists(key)) > 0) return true;

  const rows = await db.select({ userId: scores.userId, score: scores.score })
    .from(scores)
    .where(and(eq(scores.gameId, gameId), eq(scores.boardId, boardId)));
  if (rows.length === 0) return false;

  const mode = sort === 'desc' ? 'GT' : 'LT';
  const pipeline = redis.pipeline();
  for (const row of rows) {
    pipeline.zadd(key, mode, row.score, row.userId);
  }
  await pipeline.exec();
  return true;
}

async function queryPostgresScores(db: Database, gameId: string, boardId: string, sort: LeaderboardSort) {
  return db.select({ userId: scores.userId, score: scores.score })
    .from(scores)
    .where(and(eq(scores.gameId, gameId), eq(scores.boardId, boardId)))
    .orderBy(
      sort === 'desc' ? desc(scores.score) : asc(scores.score),
      sort === 'desc' ? desc(scores.userId) : asc(scores.userId),
    );
}

export async function submitScore(
  db: Database,
  getRedis: () => Promise<LeaderboardRedis | null>,
  { gameId, boardId, userId, score }: { gameId: string; boardId: string; userId: string; score: number },
) {
  if (!Number.isFinite(score)) throw new LeaderboardError('Invalid score', 400);
  const board = await findBoard(db, gameId, boardId);
  if (!board) throw new LeaderboardError('Leaderboard not found', 404);
  if (score < board.min || score > board.max) {
    throw new LeaderboardError(`Score must be between ${board.min} and ${board.max}`, 400);
  }

  const now = new Date();
  const [persisted] = await db.insert(scores)
    .values({ gameId, boardId, userId, score, createdAt: now, updatedAt: now })
    .onConflictDoUpdate({
      target: [scores.gameId, scores.boardId, scores.userId],
      set: {
        score: board.sort === 'desc'
          ? sql`GREATEST(${scores.score}, excluded.score)`
          : sql`LEAST(${scores.score}, excluded.score)`,
        updatedAt: now,
      },
    })
    .returning({ score: scores.score });

  const bestScore = persisted?.score ?? score;
  let rank: number | null = null;

  try {
    const redis = await getRedis();
    if (redis) {
      const key = zsetKey(gameId, boardId);
      const exists = await redis.exists(key);
      if (exists === 0) {
        await ensureRedisHydrated(db, redis, gameId, boardId, board.sort);
      } else {
        await redis.zadd(key, board.sort === 'desc' ? 'GT' : 'LT', bestScore, userId);
      }
      const zeroRank = board.sort === 'desc'
        ? await redis.zrevrank(key, userId)
        : await redis.zrank(key, userId);
      if (zeroRank !== null) rank = zeroRank + 1;
    }
  } catch {
    // Redis cache update/lookup is best-effort; fall back to Postgres rank below.
  }

  if (rank === null) {
    const allRows = await queryPostgresScores(db, gameId, boardId, board.sort);
    const idx = allRows.findIndex((row) => row.userId === userId);
    rank = idx >= 0 ? idx + 1 : 1;
  }

  const [entry] = await hydrateUsers(db, [{ rank, userId, score: bestScore }]);
  return { board, entry };
}

export async function getTopScores(
  db: Database,
  getRedis: () => Promise<LeaderboardRedis | null>,
  { gameId, boardId, limit = 10 }: { gameId: string; boardId: string; limit?: number },
) {
  const board = await findBoard(db, gameId, boardId);
  if (!board) throw new LeaderboardError('Leaderboard not found', 404);

  try {
    const redis = await getRedis();
    if (redis) {
      const hasData = await ensureRedisHydrated(db, redis, gameId, boardId, board.sort);
      if (!hasData) return { board, entries: [] as RankedScoreEntry[] };
      const key = zsetKey(gameId, boardId);
      const raw = board.sort === 'desc'
        ? await redis.zrevrange(key, 0, limit - 1, 'WITHSCORES')
        : await redis.zrange(key, 0, limit - 1, 'WITHSCORES');
      const entries = await hydrateUsers(db, parseZsetWithScores(raw, 1));
      return { board, entries };
    }
  } catch {
    // Fall back to Postgres when Redis is unavailable.
  }

  const rows = await db.select({ userId: scores.userId, score: scores.score })
    .from(scores)
    .where(and(eq(scores.gameId, gameId), eq(scores.boardId, boardId)))
    .orderBy(
      board.sort === 'desc' ? desc(scores.score) : asc(scores.score),
      board.sort === 'desc' ? desc(scores.userId) : asc(scores.userId),
    )
    .limit(limit);
  const entries = await hydrateUsers(db, rows.map((row, index) => ({ rank: index + 1, ...row })));
  return { board, entries };
}

export async function getAroundScores(
  db: Database,
  getRedis: () => Promise<LeaderboardRedis | null>,
  { gameId, boardId, userId, radius = 2 }: { gameId: string; boardId: string; userId: string; radius?: number },
) {
  const board = await findBoard(db, gameId, boardId);
  if (!board) throw new LeaderboardError('Leaderboard not found', 404);

  try {
    const redis = await getRedis();
    if (redis) {
      const hasData = await ensureRedisHydrated(db, redis, gameId, boardId, board.sort);
      if (!hasData) return { board, entries: [] as RankedScoreEntry[], userEntry: null };
      const key = zsetKey(gameId, boardId);
      const zeroRank = board.sort === 'desc'
        ? await redis.zrevrank(key, userId)
        : await redis.zrank(key, userId);
      if (zeroRank === null) return { board, entries: [] as RankedScoreEntry[], userEntry: null };
      const start = Math.max(0, zeroRank - radius);
      const stop = zeroRank + radius;
      const raw = board.sort === 'desc'
        ? await redis.zrevrange(key, start, stop, 'WITHSCORES')
        : await redis.zrange(key, start, stop, 'WITHSCORES');
      const entries = await hydrateUsers(db, parseZsetWithScores(raw, start + 1));
      const userEntry = entries.find((entry) => entry.userId === userId) ?? null;
      return { board, entries, userEntry };
    }
  } catch {
    // Fall back to Postgres when Redis is unavailable.
  }

  const allRows = await queryPostgresScores(db, gameId, boardId, board.sort);
  const index = allRows.findIndex((row) => row.userId === userId);
  if (index < 0) return { board, entries: [] as RankedScoreEntry[], userEntry: null };
  const start = Math.max(0, index - radius);
  const stop = Math.min(allRows.length - 1, index + radius);
  const sliced = allRows.slice(start, stop + 1).map((row, offset) => ({
    rank: start + offset + 1,
    ...row,
  }));
  const entries = await hydrateUsers(db, sliced);
  const userEntry = entries.find((entry) => entry.userId === userId) ?? null;
  return { board, entries, userEntry };
}
