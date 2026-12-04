import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  createLeaderboardRedis, getAroundScores, getTopScores, LeaderboardError, listBoards, submitScore,
  type LeaderboardRedis,
} from './service.js';

const entityId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/);
const gameParams = z.object({ gameId: entityId });
const boardParams = z.object({ gameId: entityId, boardId: entityId });
const topQuery = z.object({ limit: z.coerce.number().int().min(1).max(100).default(10) });
const aroundQuery = z.object({ radius: z.coerce.number().int().min(0).max(25).default(2) });
const submitBody = z.strictObject({ score: z.number().finite() });

export interface LeaderboardPluginOptions {
  redisUrl?: string;
  getRedis?: () => Promise<LeaderboardRedis | null>;
}

export async function leaderboardRoutes(app: FastifyInstance, options: LeaderboardPluginOptions = {}) {
  const managedRedis = options.getRedis ? undefined : createLeaderboardRedis(options.redisUrl);
  const getRedis = options.getRedis ?? (() => managedRedis!.client());

  if (managedRedis) {
    app.addHook('onClose', managedRedis.close);
  }

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof LeaderboardError) return reply.code(error.statusCode).send({ error: error.message });
    if (error && typeof error === 'object' && 'statusCode' in error
      && typeof error.statusCode === 'number' && error.statusCode >= 400 && error.statusCode < 500) {
      return reply.code(error.statusCode).send({ error: error instanceof Error ? error.message : 'Invalid request' });
    }
    request.log.error({ err: error }, 'Leaderboard request failed');
    return reply.code(500).send({ error: 'Leaderboard request failed' });
  });

  app.get('/api/leaderboard/:gameId', async (request, reply) => {
    const params = gameParams.safeParse(request.params);
    if (!params.success) throw new LeaderboardError('Invalid game ID', 400);
    reply.header('cache-control', 'public, max-age=30');
    return { boards: await listBoards(app.db, params.data.gameId) };
  });

  app.get('/api/leaderboard/:gameId/:boardId/top', async (request, reply) => {
    const params = boardParams.safeParse(request.params);
    const query = topQuery.safeParse(request.query);
    if (!params.success || !query.success) throw new LeaderboardError('Invalid leaderboard query', 400);
    reply.header('cache-control', 'no-store');
    return getTopScores(app.db, getRedis, { ...params.data, limit: query.data.limit });
  });

  app.get('/api/leaderboard/:gameId/:boardId/around', async (request, reply) => {
    reply.header('cache-control', 'private, no-store');
    const user = await app.portalUser(request.headers);
    if (!user) return reply.code(401).send({ error: 'Sign in required' });
    const params = boardParams.safeParse(request.params);
    const query = aroundQuery.safeParse(request.query);
    if (!params.success || !query.success) throw new LeaderboardError('Invalid leaderboard query', 400);
    return getAroundScores(app.db, getRedis, { ...params.data, userId: user.id, radius: query.data.radius });
  });

  app.post('/api/leaderboard/:gameId/:boardId/score', async (request, reply) => {
    reply.header('cache-control', 'private, no-store');
    if (request.headers.origin !== app.portalOrigin) {
      return reply.code(403).send({ error: 'Invalid origin' });
    }
    const user = await app.portalUser(request.headers);
    if (!user) return reply.code(401).send({ error: 'Sign in required' });
    const params = boardParams.safeParse(request.params);
    const body = submitBody.safeParse(request.body);
    if (!params.success || !body.success) throw new LeaderboardError('Invalid score submission', 400);
    return submitScore(app.db, getRedis, { ...params.data, userId: user.id, score: body.data.score });
  });
}
