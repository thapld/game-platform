import { and, eq, sql } from 'drizzle-orm';
import { games } from '@gp/db/catalog';
import { cloudData } from '@gp/db/leaderboard';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';

export const MAX_CLOUD_DATA_BYTES = 1_048_576;

const gameIdParam = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/);
const keyParam = z.string().min(1).max(128);
const putBody = z.strictObject({ value: z.unknown() });

class DataError extends Error {
  constructor(message: string, readonly statusCode: number) {
    super(message);
  }
}

type User = NonNullable<Awaited<ReturnType<FastifyInstance['portalUser']>>>;

function serializeValue(value: unknown) {
  if (value === undefined) throw new DataError('Value is required', 400);
  let serialized: string;
  try {
    serialized = JSON.stringify(value);
  } catch {
    throw new DataError('Value must be JSON serializable', 400);
  }
  if (serialized === undefined) throw new DataError('Value must be JSON serializable', 400);
  return Buffer.byteLength(serialized, 'utf8');
}

function parseParams(raw: unknown, withKey: true): { gameId: string; key: string };
function parseParams(raw: unknown, withKey: false): { gameId: string };
function parseParams(raw: unknown, withKey: boolean) {
  const schema = withKey
    ? z.object({ gameId: gameIdParam, key: keyParam })
    : z.object({ gameId: gameIdParam });
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new DataError('Invalid data parameters', 400);
  return parsed.data;
}

export async function dataRoutes(app: FastifyInstance) {
  const users = new WeakMap<FastifyRequest, User>();
  const db = app.db;

  app.addHook('onRequest', async (request, reply) => {
    reply.header('cache-control', 'private, no-store');
    if (!['GET', 'HEAD'].includes(request.method) && request.headers.origin !== app.portalOrigin) {
      return reply.code(403).send({ error: 'Invalid origin' });
    }
    const user = await app.portalUser(request.headers);
    if (!user) return reply.code(401).send({ error: 'Sign in required' });
    users.set(request, user);
  });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof DataError) return reply.code(error.statusCode).send({ error: error.message });
    if (error && typeof error === 'object' && 'statusCode' in error
      && typeof error.statusCode === 'number' && error.statusCode >= 400 && error.statusCode < 500) {
      return reply.code(error.statusCode).send({ error: error instanceof Error ? error.message : 'Invalid request' });
    }
    request.log.error({ err: error }, 'Cloud data request failed');
    return reply.code(500).send({ error: 'Cloud data request failed' });
  });

  app.get('/api/data/:gameId', async (request) => {
    const user = users.get(request)!;
    const { gameId } = parseParams(request.params, false);
    const rows = await db.select({ key: cloudData.key, value: cloudData.value, sizeBytes: cloudData.sizeBytes })
      .from(cloudData)
      .where(and(eq(cloudData.userId, user.id), eq(cloudData.gameId, gameId)));
    const items: Record<string, unknown> = {};
    let totalBytes = 0;
    for (const row of rows) {
      items[row.key] = row.value;
      totalBytes += row.sizeBytes;
    }
    return { items, totalBytes };
  });

  app.get('/api/data/:gameId/:key', async (request) => {
    const user = users.get(request)!;
    const { gameId, key } = parseParams(request.params, true);
    const [row] = await db.select({ value: cloudData.value })
      .from(cloudData)
      .where(and(eq(cloudData.userId, user.id), eq(cloudData.gameId, gameId), eq(cloudData.key, key)))
      .limit(1);
    return { key, value: row ? row.value : null, exists: Boolean(row) };
  });

  app.put('/api/data/:gameId/:key', { config: { bodyLimit: MAX_CLOUD_DATA_BYTES * 2 } }, async (request) => {
    const user = users.get(request)!;
    const { gameId, key } = parseParams(request.params, true);
    const parsed = putBody.safeParse(request.body);
    if (!parsed.success) throw new DataError('Invalid data payload', 400);
    const { value } = parsed.data;
    const sizeBytes = serializeValue(value);
    if (sizeBytes > MAX_CLOUD_DATA_BYTES) {
      throw new DataError('Cloud data limit of 1 MB exceeded', 413);
    }

    const totalBytes = await db.transaction(async (tx) => {
      const [game] = await tx.select({ id: games.id }).from(games).where(eq(games.id, gameId)).limit(1);
      if (!game) throw new DataError('Game not found', 404);

      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`cloud_data:${user.id}:${gameId}`}))`);
      const existing = await tx.select({ key: cloudData.key, sizeBytes: cloudData.sizeBytes })
        .from(cloudData)
        .where(and(eq(cloudData.userId, user.id), eq(cloudData.gameId, gameId)));

      let otherBytes = 0;
      for (const row of existing) {
        if (row.key !== key) otherBytes += row.sizeBytes;
      }
      const nextTotal = otherBytes + sizeBytes;
      if (nextTotal > MAX_CLOUD_DATA_BYTES) {
        throw new DataError('Cloud data limit of 1 MB exceeded', 413);
      }

      const now = new Date();
      await tx.insert(cloudData)
        .values({ userId: user.id, gameId, key, value, sizeBytes, updatedAt: now })
        .onConflictDoUpdate({
          target: [cloudData.userId, cloudData.gameId, cloudData.key],
          set: { value, sizeBytes, updatedAt: now },
        });
      return nextTotal;
    });

    return { key, value, totalBytes };
  });

  app.delete('/api/data/:gameId/:key', async (request) => {
    const user = users.get(request)!;
    const { gameId, key } = parseParams(request.params, true);
    const deleted = await db.delete(cloudData)
      .where(and(eq(cloudData.userId, user.id), eq(cloudData.gameId, gameId), eq(cloudData.key, key)))
      .returning({ key: cloudData.key });
    return { deleted: deleted.length > 0 };
  });

  app.delete('/api/data/:gameId', async (request) => {
    const user = users.get(request)!;
    const { gameId } = parseParams(request.params, false);
    const cleared = await db.delete(cloudData)
      .where(and(eq(cloudData.userId, user.id), eq(cloudData.gameId, gameId)))
      .returning({ key: cloudData.key });
    return { cleared: cleared.length };
  });
}
