import { users } from '@gp/db/auth';
import { games } from '@gp/db/catalog';
import { builds, studioMembers, studios, type RuntimeCheck } from '@gp/db/studio';
import { gameOriginPatternFrom } from '@gp/hosting/origin';
import { developmentPreviewSecret, signPreviewUrl } from '@gp/hosting/preview';
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { hasRole } from '../auth/routes.js';
import { registerCuration } from './curation.js';
import { InvalidBuildManifest, publicationStorage } from './storage.js';

const studioIdParams = z.object({ id: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/) });
const buildIdParams = z.object({ id: z.string().regex(/^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,58}[a-zA-Z0-9])?$/) });
const studioReview = z.strictObject({ decision: z.enum(['approve', 'reject']) });
const runtimeChecks = ['init', 'loadingStop', 'gameplayStart'] as const;
const runtimeEvidence = z.strictObject({ event: z.enum(runtimeChecks) });
const buildReview = z.strictObject({
  decision: z.enum(['approve', 'changes_requested', 'reject']),
  notes: z.string().trim().max(4_000).optional(),
});
const requiredChecks = ['size', 'archive', 'index', 'sdk', 'links', 'ads'];

class ReviewError extends Error {
  constructor(readonly statusCode: number, message: string) {
    super(message);
  }
}

export async function qaRoutes(app: FastifyInstance) {
  const storage = publicationStorage();
  app.addHook('onClose', async () => storage.close());
  app.addHook('onRequest', async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const user = await app.portalUser(request.headers);
    if (!user) return reply.code(401).send({ error: 'Sign in required' });
    if (request.routeOptions.url?.startsWith('/api/qa/admin/') && !hasRole(user, ['admin'])) {
      return reply.code(403).send({ error: 'Admin role required' });
    }
    if (!hasRole(user, ['qa', 'admin'])) return reply.code(403).send({ error: 'QA role required' });
    if (request.method !== 'GET' && request.method !== 'HEAD' && request.headers.origin !== app.portalOrigin) {
      return reply.code(403).send({ error: 'Invalid origin' });
    }
  });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof ReviewError) return reply.code(error.statusCode).send({ error: error.message });
    if (error instanceof InvalidBuildManifest) return reply.code(422).send({ error: 'Invalid staged manifest' });
    if (error && typeof error === 'object' && 'statusCode' in error
      && typeof error.statusCode === 'number' && error.statusCode >= 400 && error.statusCode < 500) {
      return reply.code(error.statusCode).send({ error: 'Invalid QA request' });
    }
    request.log.error({ err: error }, 'QA request failed');
    return reply.code(500).send({ error: 'QA request failed' });
  });

  registerCuration(app);

  app.get('/api/qa/studios', async () => ({
    studios: await app.db.select({
      id: studios.id, name: studios.name, status: studios.status, createdAt: studios.createdAt,
    }).from(studios).where(eq(studios.status, 'pending')).orderBy(asc(studios.createdAt), asc(studios.id)),
  }));

  app.post('/api/qa/studios/:id/review', async (request) => {
    const params = studioIdParams.safeParse(request.params);
    const body = studioReview.safeParse(request.body);
    if (!params.success || !body.success) throw new ReviewError(400, 'Invalid studio review');
    const { id } = params.data;
    const status = body.data.decision === 'approve' ? 'approved' : 'rejected';

    return app.db.transaction(async (tx) => {
      const [studio] = await tx.select().from(studios).where(eq(studios.id, id)).for('update');
      if (!studio) throw new ReviewError(404, 'Studio application not found');
      if (studio.status === status) return { id, status };
      if (studio.status !== 'pending') throw new ReviewError(409, 'Studio application already reviewed');
      if (status === 'approved') {
        const members = tx.select({ userId: studioMembers.userId }).from(studioMembers).where(eq(studioMembers.studioId, id));
        await tx.update(users).set({ role: 'studio', updatedAt: new Date() })
          .where(and(eq(users.role, 'player'), inArray(users.id, members)));
      }
      await tx.update(studios).set({ status }).where(eq(studios.id, id));
      return { id, status };
    });
  });

  app.get('/api/qa/builds', async () => ({
    builds: await app.db.select({
      id: builds.id, gameId: builds.gameId, title: games.title, coverUrl: games.coverUrl,
      studioName: games.studioName, version: builds.version, size: builds.size, status: builds.status,
      checks: builds.checks, runtimeChecks: builds.runtimeChecks, reviewNotes: builds.reviewNotes,
      createdAt: builds.createdAt,
    }).from(builds).innerJoin(games, eq(games.id, builds.gameId))
      .where(eq(builds.status, 'in_review')).orderBy(asc(builds.createdAt), asc(builds.id)),
  }));

  app.get('/api/qa/builds/:id/preview', async (request) => {
    const params = buildIdParams.safeParse(request.params);
    if (!params.success) throw new ReviewError(400, 'Invalid build ID');
    const [build] = await app.db.select().from(builds).where(eq(builds.id, params.data.id));
    if (!build) throw new ReviewError(404, 'Build not found');
    if (build.status !== 'in_review') throw new ReviewError(409, 'Build is not in review');
    const secret = process.env.GAME_PREVIEW_SECRET
      ?? (process.env.NODE_ENV === 'production' ? undefined : developmentPreviewSecret);
    if (!secret) throw new ReviewError(503, 'Preview unavailable');
    const gameOriginPattern = gameOriginPatternFrom(process.env);
    const url = await signPreviewUrl({ gameId: build.gameId, buildId: build.id, gameOriginPattern, secret });
    return { url };
  });

  app.post('/api/qa/builds/:id/runtime', async (request) => {
    const params = buildIdParams.safeParse(request.params);
    const body = runtimeEvidence.safeParse(request.body);
    if (!params.success || !body.success) throw new ReviewError(400, 'Invalid runtime check');
    const { id } = params.data;

    return app.db.transaction(async (tx) => {
      const [build] = await tx.select().from(builds).where(eq(builds.id, id)).for('update');
      if (!build) throw new ReviewError(404, 'Build not found');
      if (build.status !== 'in_review') throw new ReviewError(409, 'Build is not in review');
      const recorded = new Set<RuntimeCheck>([...build.runtimeChecks, body.data.event]);
      const evidence = runtimeChecks.filter((event) => recorded.has(event));
      if (evidence.length !== build.runtimeChecks.length) {
        await tx.update(builds).set({ runtimeChecks: evidence, updatedAt: new Date() }).where(eq(builds.id, id));
      }
      return { id, runtimeChecks: evidence };
    });
  });

  app.post('/api/qa/builds/:id/review', async (request) => {
    const params = buildIdParams.safeParse(request.params);
    const body = buildReview.safeParse(request.body);
    if (!params.success || !body.success) throw new ReviewError(400, 'Invalid build review');
    const { id } = params.data;
    const { decision, notes } = body.data;
    const status = decision === 'approve' ? 'approved' : decision === 'reject' ? 'rejected' : decision;

    return app.db.transaction(async (tx) => {
      const [build] = await tx.select().from(builds).where(eq(builds.id, id)).for('update');
      if (!build) throw new ReviewError(404, 'Build not found');
      if (build.status === status) return { id, status, reviewNotes: build.reviewNotes };
      if (build.status !== 'in_review') throw new ReviewError(409, 'Build already reviewed');

      const now = new Date();
      if (status === 'approved') {
        const hasStaticChecks = requiredChecks.every((key) => build.checks.some((check) => check.id === key && check.passed === true));
        if (!hasStaticChecks || build.checks.some((check) => !check.passed)
          || !runtimeChecks.every((check) => build.runtimeChecks.includes(check))) {
          throw new ReviewError(409, 'Required QA checks are incomplete');
        }

        const [game] = await tx.select().from(games).where(eq(games.id, build.gameId)).for('no key update');
        try {
          await storage.publish(build.gameId, build.id);
        } catch (error) {
          if (error instanceof InvalidBuildManifest) throw error;
          request.log.error({ err: error }, 'Build storage publication failed');
          throw new ReviewError(502, 'Build storage publication failed');
        }
        await tx.update(games).set({
          status: game.status === 'archived' ? 'archived' : 'published', liveBuildId: id,
          firstPublishedAt: game.firstPublishedAt ?? now, updatedAt: now,
        }).where(eq(games.id, build.gameId));
      }

      const reviewNotes = notes ?? build.reviewNotes;
      await tx.update(builds).set({ status, reviewNotes, updatedAt: now, ...(status === 'approved' && { publishedAt: now }) }).where(eq(builds.id, id));
      return { id, status, reviewNotes };
    });
  });
}
