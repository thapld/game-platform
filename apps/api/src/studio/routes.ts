import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { catalogGameColumns, categories, games } from '@gp/db/catalog';
import { builds, gameBackendDomains, studioGameDefinitions, studioMembers, studios, studioAgreements } from '@gp/db/studio';
import { STUDIO_AGREEMENT_VERSION } from '@gp/db/studio-agreement';
import multipart from '@fastify/multipart';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { buildVersion, entityId, gameInput, gameMetadata, studioInput, type GameMetadata } from './input.js';
import { buildLimit, studioUploads, UploadRejected } from './uploads.js';

class StudioError extends Error {
  constructor(message: string, readonly statusCode: number) {
    super(message);
  }
}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  throw new StudioError(`${issue.path.join('.') || 'Input'}: ${issue.message}`, 400);
}

// Browsers report ZIP archives under several MIME types; the stream is also checked for a ZIP signature.
const zipTypes = new Set(['application/zip', 'application/x-zip-compressed', 'application/x-zip', 'application/zip-compressed']);

const publicGame = { ...catalogGameColumns, status: games.status, studioId: games.studioId };
type User = NonNullable<Awaited<ReturnType<FastifyInstance['portalUser']>>>;
type Params<T extends string> = { Params: Record<T, string> };

export async function studioRoutes(app: FastifyInstance) {
  const uploads = studioUploads();
  const users = new WeakMap<FastifyRequest, User>();
  const db = app.db;
  await app.register(multipart);
  app.addHook('onClose', uploads.close);
  app.addHook('onRequest', async (request, reply) => {
    reply.header('cache-control', 'private, no-store');
    if (!['GET', 'HEAD'].includes(request.method) && request.headers.origin !== app.portalOrigin) {
      return reply.code(403).send({ error: 'Invalid origin' });
    }
    const user = await app.portalUser(request.headers);
    if (!user) return reply.code(401).send({ error: 'Sign in required' });
    users.set(request, user);
  });

  function memberStudios(userId: string) {
    return db.select({ studio: studios }).from(studios).innerJoin(studioMembers, eq(studios.id, studioMembers.studioId))
      .where(eq(studioMembers.userId, userId));
  }

  async function memberStudio(userId: string, studioId: string) {
    const [row] = await db.select({ studio: studios }).from(studios)
      .innerJoin(studioMembers, eq(studios.id, studioMembers.studioId))
      .where(and(eq(studios.id, studioId), eq(studioMembers.userId, userId)));
    if (!row) throw new StudioError('Studio not found', 404);
    if (row.studio.status !== 'approved') throw new StudioError('Studio approval required', 403);
    return row.studio;
  }

  async function memberGame(userId: string, gameId: string) {
    const [row] = await db.select({ game: publicGame, studioStatus: studios.status }).from(games)
      .innerJoin(studios, eq(studios.id, games.studioId))
      .innerJoin(studioMembers, eq(studioMembers.studioId, studios.id))
      .where(and(eq(games.id, gameId), eq(studioMembers.userId, userId)));
    if (!row) throw new StudioError('Game not found', 404);
    if (row.studioStatus !== 'approved') throw new StudioError('Studio approval required', 403);
    return row.game;
  }

  async function gameWithDefinitions(game: Pick<typeof games.$inferSelect, keyof typeof publicGame>) {
    const [domains, [definitions]] = await Promise.all([
      db.select({ origin: gameBackendDomains.origin }).from(gameBackendDomains)
        .where(eq(gameBackendDomains.gameId, game.id)).orderBy(asc(gameBackendDomains.origin)),
      db.select().from(studioGameDefinitions).where(eq(studioGameDefinitions.gameId, game.id)),
    ]);
    return {
      ...game, backendOrigins: domains.map(({ origin }) => origin),
      achievements: definitions?.achievements ?? [], leaderboards: definitions?.leaderboards ?? [],
    };
  }

  async function saveGame(request: FastifyRequest, id: string, metadata: GameMetadata, create?: {
    studioId: string; studioName: string; slug: string;
  }) {
    const { backendOrigins, achievements, leaderboards, ...fields } = metadata;
    const [category] = await db.select({ id: categories.id }).from(categories).where(eq(categories.id, fields.categoryId));
    if (!category) throw new StudioError('Unknown category', 400);
    const game = await db.transaction(async (tx) => {
      const [result] = create
        ? await tx.insert(games).values({ id, ...create, ...fields }).onConflictDoNothing().returning(publicGame)
        : await tx.update(games).set({ ...fields, updatedAt: new Date() }).where(eq(games.id, id)).returning(publicGame);
      if (!result) throw new StudioError(create ? 'Game slug already exists' : 'Game not found', create ? 409 : 404);
      await tx.delete(gameBackendDomains).where(eq(gameBackendDomains.gameId, id));
      if (backendOrigins.length) await tx.insert(gameBackendDomains).values(backendOrigins.map((origin) => ({ gameId: id, origin })));
      await tx.insert(studioGameDefinitions).values({ gameId: id, achievements, leaderboards })
        .onConflictDoUpdate({ target: studioGameDefinitions.gameId, set: { achievements, leaderboards } });
      return result;
    });
    request.log.info({ gameId: id }, create ? 'Studio game created' : 'Studio game edited');
    return { ...game, backendOrigins, achievements, leaderboards };
  }

  app.get('/api/studio', async (request) => {
    const user = users.get(request)!;
    const [rows, categoryRows] = await Promise.all([
      memberStudios(user.id).orderBy(asc(studios.createdAt), asc(studios.id)),
      db.select().from(categories).orderBy(asc(categories.position)),
    ]);
    const studioRows = rows.map(({ studio }) => studio);
    const approved = studioRows.filter(({ status }) => status === 'approved').map(({ id }) => id);
    const gameRows = approved.length ? await db.select(publicGame).from(games)
      .where(inArray(games.studioId, approved)).orderBy(desc(games.updatedAt)) : [];
    const buildRows = gameRows.length ? await db.select().from(builds)
      .where(inArray(builds.gameId, gameRows.map(({ id }) => id))).orderBy(desc(builds.createdAt)) : [];
    return { studios: studioRows, games: gameRows, builds: buildRows, categories: categoryRows, maxBuildBytes: buildLimit(), agreementVersion: STUDIO_AGREEMENT_VERSION };
  });

  app.post('/api/studio', async (request, reply) => {
    const { name, agreementVersion } = parse(studioInput, request.body);
    const user = users.get(request)!;
    const id = randomUUID();
    const studio = await db.transaction(async (tx) => {
      const [row] = await tx.insert(studios).values({ id, name, refCode: randomUUID().replaceAll('-', '') }).returning();
      await tx.insert(studioMembers).values({ studioId: id, userId: user.id });
      await tx.insert(studioAgreements).values({ studioId: id, acceptedBy: user.id, version: agreementVersion });
      return row;
    });
    return reply.code(201).send({ studio });
  });

  app.post<Params<'studioId'>>('/api/studio/:studioId/games', async (request, reply) => {
    const studio = await memberStudio(users.get(request)!.id, parse(entityId, request.params.studioId));
    const { slug, ...metadata } = parse(gameInput, request.body);
    const game = await saveGame(request, slug, metadata, { slug, studioId: studio.id, studioName: studio.name });
    return reply.code(201).send({ game });
  });

  app.get<Params<'gameId'>>('/api/studio/games/:gameId', async (request) => {
    const game = await memberGame(users.get(request)!.id, parse(entityId, request.params.gameId));
    return { game: await gameWithDefinitions(game) };
  });

  app.put<Params<'gameId'>>('/api/studio/games/:gameId', async (request) => {
    const game = await memberGame(users.get(request)!.id, parse(entityId, request.params.gameId));
    return { game: await saveGame(request, game.id, parse(gameMetadata, request.body)) };
  });

  // D24: the ZIP streams through the API into object storage; the bucket is never exposed to browsers.
  app.post<Params<'gameId'>>('/api/studio/games/:gameId/builds', async (request, reply) => {
    const game = await memberGame(users.get(request)!.id, parse(entityId, request.params.gameId));
    if (!request.isMultipart()) throw new StudioError('Send the build as multipart/form-data', 415);
    // An early rejection leaves the rest of the request body unread; do not reuse the connection.
    reply.header('connection', 'close');
    const limit = buildLimit();
    const part = await request.file({ limits: { fields: 1, files: 1, parts: 2, fieldSize: 200, fileSize: limit + 1 } });
    if (!part || part.fieldname !== 'file') throw new StudioError('Attach the build ZIP as the file field', 400);
    const field = part.fields.version;
    const version = parse(buildVersion, field && !Array.isArray(field) && field.type === 'field' ? field.value : undefined);
    if (!part.filename.toLowerCase().endsWith('.zip') || !zipTypes.has(part.mimetype.toLowerCase())) {
      throw new StudioError('Build must be a .zip file', 415);
    }
    const [taken] = await db.select({ id: builds.id }).from(builds)
      .where(and(eq(builds.gameId, game.id), eq(builds.version, version)));
    if (taken) throw new StudioError('Build version already exists', 409);

    const id = randomUUID();
    let size: number;
    try {
      size = await uploads.store(id, part.file, limit);
    } catch (error) {
      if (error instanceof UploadRejected) throw error;
      if (error instanceof Error && 'code' in error && error.code === 'FST_REQ_FILE_TOO_LARGE') {
        throw new StudioError('Build exceeds the upload size limit', 413);
      }
      request.log.warn({ err: error, gameId: game.id }, 'Build upload failed');
      throw new StudioError('Build upload failed. Retry the upload.', 502);
    }
    const [build] = await db.insert(builds).values({ id, gameId: game.id, version, size, status: 'uploaded' })
      .onConflictDoNothing().returning();
    if (!build) {
      await uploads.remove(id).catch(() => {});
      throw new StudioError('Build version already exists', 409);
    }
    request.log.info({ gameId: game.id, buildId: id, size }, 'Studio build uploaded');
    try {
      await uploads.enqueue(id);
    } catch (error) {
      request.log.error({ err: error, buildId: id }, 'Build enqueue failed');
      throw new StudioError('Build queue unavailable. Retry submission.', 503);
    }
    return reply.code(201).send({ build });
  });

  app.post<Params<'buildId'>>('/api/studio/builds/:buildId/submit', async (request) => {
    const id = parse(entityId, request.params.buildId);
    const user = users.get(request)!;
    const [row] = await db.select({ build: builds, studioStatus: studios.status }).from(builds)
      .innerJoin(games, eq(games.id, builds.gameId))
      .innerJoin(studios, eq(studios.id, games.studioId))
      .innerJoin(studioMembers, eq(studioMembers.studioId, studios.id))
      .where(and(eq(builds.id, id), eq(studioMembers.userId, user.id)));
    if (!row) throw new StudioError('Build not found', 404);
    if (row.studioStatus !== 'approved') throw new StudioError('Studio approval required', 403);
    // Retries the queue hand-off for an upload that is already stored.
    if (row.build.status !== 'uploaded') return { build: row.build };
    try {
      await uploads.enqueue(id);
    } catch (error) {
      request.log.error({ err: error, buildId: id }, 'Build enqueue failed');
      throw new StudioError('Build queue unavailable. Retry submission.', 503);
    }
    const [current] = await db.select().from(builds).where(eq(builds.id, id));
    return { build: current ?? row.build };
  });
}
