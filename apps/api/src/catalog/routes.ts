import { and, asc, count, desc, eq, isNotNull, ne, sql } from 'drizzle-orm';
import { catalogGameColumns, categories, gameReports, games, houseAds } from '@gp/db/catalog';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { registerCoverReads } from './covers.js';

const slug = z.string().regex(/^[a-z0-9][a-z0-9-]{0,127}$/);
const filters = z.object({
  q: z.string().trim().max(100).default(''),
  category: slug.optional(),
  sort: z.enum(['recommended', 'popular', 'new', 'trending']).default('recommended'),
  featured: z.enum(['true']).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(24),
  offset: z.coerce.number().int().min(0).max(10_000).default(0),
});
const publicGame = sql`${games.status} = 'published'`;

export async function catalogRoutes(app: FastifyInstance) {
  registerCoverReads(app);

  app.post('/api/catalog/games/:slug/report', async (request, reply) => {
    reply.header('cache-control', 'private, no-store');
    if (request.headers.origin !== app.portalOrigin) return reply.code(403).send({ error: 'Invalid origin' });
    const user = await app.portalUser(request.headers);
    if (!user) return reply.code(401).send({ error: 'Sign in to report a game' });
    const params = z.object({ slug }).safeParse(request.params);
    const body = z.strictObject({ detail: z.string().trim().min(1).max(1000) }).safeParse(request.body);
    if (!params.success || !body.success) return reply.code(400).send({ error: 'Invalid report' });
    const result = await app.db.transaction(async (tx) => {
      const [game] = await tx.select({ id: games.id }).from(games).where(and(publicGame, eq(games.slug, params.data.slug)));
      if (!game) return 404;
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${user.id}))`);
      const [recent] = await tx.select({ total: count() }).from(gameReports)
        .where(and(eq(gameReports.userId, user.id), sql`${gameReports.createdAt} > now() - interval '1 hour'`));
      if (recent.total >= 5) return 429;
      await tx.insert(gameReports).values({ id: crypto.randomUUID(), userId: user.id, gameId: game.id, detail: body.data.detail });
      return 201;
    });
    if (result !== 201) return reply.code(result).send({ error: result === 404 ? 'Game not found' : 'Too many reports' });
    return reply.code(201).send({ sent: true });
  });

  app.get('/api/catalog/house-ad', async (_request, reply) => {
    const [ad] = await app.db.select({ title: houseAds.title, imageUrl: houseAds.imageUrl, slug: games.slug })
      .from(houseAds).innerJoin(games, eq(games.id, houseAds.gameId))
      .where(and(publicGame, eq(houseAds.enabled, true))).orderBy(sql`random()`).limit(1);
    return reply.header('cache-control', 'no-store').send({ ad: ad ?? null });
  });

  app.get('/v1/games', async (request, reply) => {
    const query = filters.safeParse(request.query);
    if (!query.success) return reply.code(400).send({ error: 'Invalid catalog filters' });
    const { category, q, sort, featured, limit, offset } = query.data;
    const normalized = sql`lower(unaccent(${q}))`;
    const tsquery = sql`plainto_tsquery('simple', ${normalized})`;
    const where = and(
      publicGame,
      featured ? isNotNull(games.featuredRank) : undefined,
      category ? eq(games.categoryId, category) : undefined,
      q ? sql`(${games.searchDocument} @@ ${tsquery} or ${normalized} <% ${games.searchTitle})` : undefined,
    );
    const order = featured ? [asc(games.featuredRank)]
      : sort === 'trending' ? [desc(games.trendingScore), asc(games.catalogRank)]
      : sort === 'new' ? [sql`${games.firstPublishedAt} desc nulls last`, desc(games.updatedAt)]
      : sort === 'popular' ? [desc(games.playerCount)] : [asc(games.catalogRank)];
    const relevance = q && sort === 'recommended'
      ? [desc(sql`exists (
          select 1 from categories c where c.id = ${games.categoryId}
            and (lower(unaccent(c.name->>'en')) = ${normalized} or lower(unaccent(c.name->>'vi')) = ${normalized})
        )`), desc(sql`ts_rank(${games.searchDocument}, ${tsquery})`), desc(sql`word_similarity(${normalized}, ${games.searchTitle})`)]
      : [];
    const [rows, [{ total }], categoryRows] = await Promise.all([
      app.db.select(catalogGameColumns).from(games).where(where)
        .orderBy(...relevance, ...order, asc(games.slug)).limit(limit).offset(offset),
      app.db.select({ total: count() }).from(games).where(where),
      app.db.select().from(categories).orderBy(asc(categories.position), asc(categories.id)),
    ]);
    return { games: rows, categories: categoryRows, total };
  });

  app.get('/v1/games/random', async (_request, reply) => {
    const [game] = await app.db.select({ slug: games.slug }).from(games)
      .where(and(publicGame, isNotNull(games.liveBuildId))).orderBy(sql`random()`).limit(1);
    if (!game) return reply.code(404).send({ error: 'No playable games' });
    return game;
  });

  app.get('/v1/games/:slug', async (request, reply) => {
    const params = z.object({ slug }).safeParse(request.params);
    if (!params.success) return reply.code(404).send({ error: 'Game not found' });

    const [result] = await app.db.select({ game: catalogGameColumns, category: categories }).from(games)
      .innerJoin(categories, eq(categories.id, games.categoryId))
      .where(and(publicGame, eq(games.slug, params.data.slug))).limit(1);
    if (!result) return reply.code(404).send({ error: 'Game not found' });

    const related = await app.db.select(catalogGameColumns).from(games)
      .where(and(publicGame, ne(games.id, result.game.id)))
      .orderBy(desc(sql`${games.categoryId} = ${result.game.categoryId}`), asc(games.catalogRank), asc(games.slug))
      .limit(5);
    return { ...result, related };
  });
}
