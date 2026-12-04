import { gameReports, games, houseAds } from '@gp/db/catalog';
import { builds } from '@gp/db/studio';
import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

const id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/);
const pathId = z.object({ id });
const options = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('rollback'), currentBuildId: id }),
  z.strictObject({ action: z.literal('delist') }),
  z.strictObject({ action: z.literal('relist') }),
]);
const featured = z.strictObject({
  gameIds: z.array(id).max(3).refine((ids) => new Set(ids).size === ids.length),
});
const title = z.string().trim().min(1).max(120);
const ad = z.strictObject({
  gameId: id,
  title: z.strictObject({ en: title, vi: title }),
  imageUrl: z.string().trim().max(2048).refine((value) => {
    if (/^\/(?!\/)[\w./-]+$/.test(value)) return true;
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && !url.username && !url.password;
    } catch {
      return false;
    }
  }),
  enabled: z.boolean(),
});

export function registerCuration(app: FastifyInstance) {
  app.get('/api/qa/admin/games', async () => ({
    games: await app.db.select({
      id: games.id, title: games.title, slug: games.slug, status: games.status,
      featuredRank: games.featuredRank, liveBuildId: games.liveBuildId,
    }).from(games).where(ne(games.status, 'draft')).orderBy(asc(games.slug)),
  }));

  app.post('/api/qa/admin/games/:id/lifecycle', async (request, reply) => {
    const params = pathId.safeParse(request.params);
    const body = options.safeParse(request.body);
    if (!params.success || !body.success) return reply.code(400).send({ error: 'Invalid lifecycle request' });
    const result = await app.db.transaction(async (tx) => {
      const [game] = await tx.select().from(games).where(eq(games.id, params.data.id)).for('no key update');
      if (!game) return { statusCode: 404, error: 'Game not found' } as const;
      if (game.status === 'draft') return { statusCode: 409, error: 'Game has not been published' } as const;
      const { action } = body.data;
      if (action === 'relist' && !game.liveBuildId) return { statusCode: 409, error: 'No published build' } as const;

      let liveBuildId = game.liveBuildId;
      if (body.data.action === 'rollback') {
        if (body.data.currentBuildId !== liveBuildId) return { statusCode: 409, error: 'Live build changed. Refresh the game list.' } as const;
        const releaseTime = sql`coalesce(${builds.publishedAt}, ${builds.updatedAt})`;
        const versions = await tx.select({ id: builds.id }).from(builds)
          .where(and(eq(builds.gameId, game.id), eq(builds.status, 'approved')))
          .orderBy(desc(releaseTime), desc(builds.id));
        const current = versions.findIndex((version) => version.id === liveBuildId);
        const previous = current === -1 ? undefined : versions[current + 1];
        if (!previous) return { statusCode: 409, error: 'No previous approved build' } as const;
        liveBuildId = previous.id;
      }
      const status = action === 'delist' ? 'archived' : action === 'relist' ? 'published' : game.status;
      const [updated] = await tx.update(games).set({ status, liveBuildId, updatedAt: new Date() })
        .where(eq(games.id, game.id)).returning({ id: games.id, status: games.status, liveBuildId: games.liveBuildId });
      return { statusCode: 200, game: updated } as const;
    });
    return result.statusCode === 200 ? result.game : reply.code(result.statusCode).send({ error: result.error });
  });

  app.put('/api/qa/admin/featured', async (request, reply) => {
    const parsed = featured.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid featured selection' });
    const { gameIds } = parsed.data;
    const saved = await app.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('catalog-featured'))`);
      const selected = gameIds.length ? await tx.select({ id: games.id }).from(games)
        .where(and(inArray(games.id, gameIds), eq(games.status, 'published')))
        .orderBy(asc(games.id)).for('no key update') : [];
      if (selected.length !== gameIds.length) return false;
      await tx.update(games).set({ featuredRank: null }).where(isNotNull(games.featuredRank));
      for (const [featuredRank, gameId] of gameIds.entries()) {
        await tx.update(games).set({ featuredRank }).where(eq(games.id, gameId));
      }
      return true;
    });
    if (!saved) return reply.code(409).send({ error: 'Only published games can be featured' });
    return { gameIds };
  });

  app.get('/api/qa/reports', async () => ({
    reports: await app.db.select({
      id: gameReports.id, title: games.title, detail: gameReports.detail, createdAt: gameReports.createdAt,
    }).from(gameReports).innerJoin(games, eq(games.id, gameReports.gameId))
      .where(isNull(gameReports.resolvedAt)).orderBy(asc(gameReports.createdAt), asc(gameReports.id)).limit(100),
  }));

  app.post('/api/qa/reports/:id/resolve', async (request, reply) => {
    const params = pathId.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: 'Invalid report ID' });
    const [resolved] = await app.db.update(gameReports).set({
      resolvedAt: sql`coalesce(${gameReports.resolvedAt}, now())`,
    }).where(eq(gameReports.id, params.data.id)).returning({ id: gameReports.id });
    if (!resolved) return reply.code(404).send({ error: 'Report not found' });
    return resolved;
  });

  app.get('/api/qa/admin/house-ads', async () => ({
    ads: await app.db.select().from(houseAds).orderBy(desc(houseAds.createdAt), asc(houseAds.id)),
  }));

  app.post('/api/qa/admin/house-ads', async (request, reply) => {
    const parsed = ad.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid house ad' });
    const [game] = await app.db.select({ id: games.id }).from(games).where(eq(games.id, parsed.data.gameId));
    if (!game) return reply.code(404).send({ error: 'Game not found' });
    const [created] = await app.db.insert(houseAds).values({ id: crypto.randomUUID(), ...parsed.data }).returning();
    return reply.code(201).send({ ad: created });
  });

  app.put('/api/qa/admin/house-ads/:id', async (request, reply) => {
    const params = pathId.safeParse(request.params);
    const parsed = ad.safeParse(request.body);
    if (!params.success || !parsed.success) return reply.code(400).send({ error: 'Invalid house ad' });
    const [game] = await app.db.select({ id: games.id }).from(games).where(eq(games.id, parsed.data.gameId));
    if (!game) return reply.code(404).send({ error: 'Game not found' });
    const [updated] = await app.db.update(houseAds).set(parsed.data).where(eq(houseAds.id, params.data.id)).returning();
    if (!updated) return reply.code(404).send({ error: 'House ad not found' });
    return { ad: updated };
  });

  app.delete('/api/qa/admin/house-ads/:id', async (request, reply) => {
    const params = pathId.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: 'Invalid house ad ID' });
    const [deleted] = await app.db.delete(houseAds).where(eq(houseAds.id, params.data.id)).returning({ id: houseAds.id });
    if (!deleted) return reply.code(404).send({ error: 'House ad not found' });
    return reply.code(204).send();
  });
}
