import Fastify from 'fastify';
import { expect, test } from 'vitest';

test('studio reads require a verified session and writes require the exact portal origin', async () => {
  const app = Fastify();
  app.decorate('portalOrigin', 'https://portal.example');
  app.decorate('portalUser', async () => null);
  try {
    const routes = await import('../src/studio/routes.js');
    await app.register(routes.studioRoutes);
    expect((await app.inject('/api/studio')).statusCode).toBe(401);
    expect((await app.inject({
      method: 'POST', url: '/api/studio', headers: { origin: 'https://portal.example/' }, payload: { name: 'New studio' },
    })).statusCode).toBe(403);
    expect((await app.inject({
      method: 'POST', url: '/api/studio', headers: { origin: 'https://portal.example' }, payload: { name: 'New studio' },
    })).statusCode).toBe(401);
  } finally {
    await app.close();
  }
});

test('game definitions validate XP ranges, uniqueness and canonical backend origins', async () => {
  const { gameMetadata } = await import('../src/studio/input.js');
  const name = { en: 'Goal', vi: 'Mục tiêu' };
  const metadata = {
    title: name, description: name, categoryId: 'action', coverUrl: '', backendOrigins: ['https://game-api.example'],
    achievements: [{ id: 'goal', name, xp: 10 }], leaderboards: [{ id: 'high', name, min: 0, max: 100, sort: 'desc' }],
  };
  expect(gameMetadata.safeParse(metadata).success).toBe(true);
  expect(gameMetadata.safeParse({ ...metadata, achievements: [{ id: 'goal', name, xp: 501 }] }).success).toBe(false);
  expect(gameMetadata.safeParse({ ...metadata, achievements: [...metadata.achievements, ...metadata.achievements] }).success).toBe(false);
  expect(gameMetadata.safeParse({ ...metadata, backendOrigins: ['https://game-api.example/game'] }).success).toBe(false);
});

test('studio approval and membership guard game management and size-bound builds', async () => {
  const { randomUUID } = await import('node:crypto');
  const { connectDatabase, databaseUrl } = await import('@gp/db');
  const { categories, games } = await import('@gp/db/catalog');
  const { users } = await import('@gp/db/auth');
  const { studios } = await import('@gp/db/studio');
  const { eq, inArray } = await import('drizzle-orm');
  const { studioRoutes } = await import('../src/studio/routes.js');
  const { db, close } = connectDatabase(databaseUrl());
  const token = randomUUID().slice(0, 12);
  const owner = `studio-owner-${token}`;
  const outsider = `studio-other-${token}`;
  const slug = `studio-game-${token}`;
  const categoryId = `studio-category-${token}`;
  const origin = 'https://portal.example';
  const app = Fastify();
  let studioId: string | undefined;
  app.decorate('db', db);
  app.decorate('portalOrigin', origin);
  // Supply a verified-session boundary. The database and route handlers are real.
  app.decorate('portalUser', async (headers) => {
    const id = headers.authorization;
    if (id !== owner && id !== outsider) return null;
    return { id, username: id, name: id, role: 'player', email: `${id}@example.com`, level: 1, xp: 0 };
  });
  await app.register(studioRoutes);
  const name = { en: 'Mobile Run', vi: 'Chạy trên di động' };
  const metadata = {
    title: name, description: name, categoryId, coverUrl: '',
    controls: [{ keys: 'Tap', label: name, mobile: true }],
    backendOrigins: ['https://game-api.example'],
    achievements: [{ id: 'finish', name, xp: 500 }],
    leaderboards: [{ id: 'fastest', name, min: 0, max: 1000, sort: 'asc' }],
  };
  const headers = { origin, authorization: owner };
  try {
    await db.insert(users).values([owner, outsider].map((id) => ({ id, name: id, username: id, email: `${id}@example.com` })));
    await db.insert(categories).values({ id: categoryId, name });

    const zeroState = await app.inject({ url: '/api/studio', headers });
    expect(zeroState.statusCode).toBe(200);
    expect(zeroState.json()).toMatchObject({ studios: [], games: [], builds: [] });

    const created = await app.inject({ method: 'POST', url: '/api/studio', headers, payload: { name: 'Mobile Games' } });
    expect(created.statusCode).toBe(201);
    studioId = created.json().studio.id as string;
    expect(created.json().studio.status).toBe('pending');
    const createGame = { method: 'POST', url: `/api/studio/${studioId}/games`, headers, payload: { ...metadata, slug } } as const;
    expect((await app.inject(createGame)).statusCode).toBe(403);
    await db.update(studios).set({ status: 'approved' }).where(eq(studios.id, studioId));
    expect((await app.inject({ ...createGame, headers: { ...headers, authorization: outsider } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: `/api/studio/${studioId}/games`, headers, payload: { ...metadata, slug, categoryId: 'missing-cat' } })).statusCode).toBe(400);
    expect((await app.inject(createGame)).statusCode).toBe(201);
    expect((await app.inject(createGame)).statusCode).toBe(409);
    const gameUrl = `/api/studio/games/${slug}`;
    const found = await app.inject({ url: gameUrl, headers });
    expect(found.json().game).toMatchObject(metadata);
    expect((await app.inject({ url: gameUrl, headers: { authorization: outsider } })).statusCode).toBe(404);
    expect((await app.inject({
      method: 'PUT', url: gameUrl, headers, payload: {
        ...metadata,
        shortTitle: { en: 'MRun', vi: 'Chạy' },
        tags: [{ en: 'Arcade', vi: 'Giải trí' }],
        controls: [...metadata.controls, { keys: 'Space', label: { en: 'Jump', vi: 'Nhảy' }, mobile: false }],
        backendOrigins: [],
      },
    })).statusCode).toBe(200);
    expect((await app.inject({ url: gameUrl, headers })).json().game).toMatchObject({
      shortTitle: { en: 'MRun', vi: 'Chạy' },
      tags: [{ en: 'Arcade', vi: 'Giải trí' }],
      backendOrigins: [],
    });
    const reserve = { method: 'POST', url: gameUrl + '/builds', headers } as const;
    expect((await app.inject({ ...reserve, payload: { size: 300_000_000, version: '1.0.0' } })).statusCode).toBe(413);
    const reserved = await app.inject({ ...reserve, payload: { size: 100, version: '1.0.0' } });
    expect(reserved.statusCode).toBe(201);
    const { build, uploadUrl, uploadHeaders } = reserved.json();
    expect(uploadHeaders).toEqual({ 'Content-Type': 'application/zip', 'If-None-Match': '*' });
    expect(new URL(uploadUrl).pathname).toMatch(new RegExp(`/uploads/${build.id}$`));
    expect(new URL(uploadUrl).searchParams.get('X-Amz-SignedHeaders')?.split(';'))
      .toEqual(expect.arrayContaining(['content-length', 'content-type', 'if-none-match']));
    const duplicate = await app.inject({ ...reserve, payload: { size: 100, version: '1.0.0' } });
    expect(duplicate.json().build.id).toBe(build.id);
    expect((await app.inject({ ...reserve, payload: { size: 200, version: '1.0.0' } })).statusCode).toBe(409);
    expect((await app.inject({
      method: 'POST', url: `/api/studio/builds/${build.id}/submit`, headers: { ...headers, authorization: outsider },
    })).statusCode).toBe(404);
    expect((await app.inject({
      method: 'POST', url: `/api/studio/builds/${build.id}/submit`, headers,
    })).statusCode).toBe(422);
  } finally {
    await app.close();
    try {
      await db.delete(games).where(eq(games.id, slug));
      if (studioId) await db.delete(studios).where(eq(studios.id, studioId));
      await db.delete(categories).where(eq(categories.id, categoryId));
      await db.delete(users).where(inArray(users.id, [owner, outsider]));
    } finally {
      await close();
    }
  }
});

test('build submission validates S3 HEAD metadata and enqueues deterministic BullMQ job', async () => {
  const { randomUUID } = await import('node:crypto');
  const {
    CreateBucketCommand, DeleteObjectCommand, HeadBucketCommand, PutObjectCommand, S3Client, S3ServiceException,
  } = await import('@aws-sdk/client-s3');
  const { Queue } = await import('bullmq');
  const { connectDatabase, databaseUrl } = await import('@gp/db');
  const { users } = await import('@gp/db/auth');
  const { categories, games } = await import('@gp/db/catalog');
  const { studioMembers, studios } = await import('@gp/db/studio');
  const { eq } = await import('drizzle-orm');
  const { studioRoutes } = await import('../src/studio/routes.js');

  const token = randomUUID().slice(0, 12);
  const queuePrefix = process.env.BUILD_QUEUE_PREFIX ?? `gp-api-test-${token}`;
  const previousPrefix = process.env.BUILD_QUEUE_PREFIX;
  process.env.BUILD_QUEUE_PREFIX = queuePrefix;

  const owner = `studio-sub-${token}`;
  const studioId = `studio-sub-${token}`;
  const categoryId = `cat-sub-${token}`;
  const gameId = `game-sub-${token}`;
  const origin = 'https://portal.example';
  const bucket = process.env.S3_BUCKET ?? 'game-builds';
  const endpoint = process.env.S3_ENDPOINT ?? 'http://127.0.0.1:9000';
  const redisUrl = process.env.REDIS_URL ?? 'redis://127.0.0.1:56379';

  const s3 = new S3Client({
    region: 'us-east-1',
    endpoint,
    forcePathStyle: true,
    credentials: {
      accessKeyId: process.env.S3_ACCESS_KEY_ID ?? 'gp_local',
      secretAccessKey: process.env.S3_SECRET_ACCESS_KEY ?? 'gp_local_dev',
    },
  });
  try {
    await s3.send(new HeadBucketCommand({ Bucket: bucket }));
  } catch (error) {
    if (error instanceof S3ServiceException && error.$metadata.httpStatusCode === 404) {
      await s3.send(new CreateBucketCommand({ Bucket: bucket }));
    } else {
      throw error;
    }
  }

  const { db, close } = connectDatabase(databaseUrl());
  const app = Fastify();
  app.decorate('db', db);
  app.decorate('portalOrigin', origin);
  app.decorate('portalUser', async (headers) => (headers.authorization === owner
    ? { id: owner, username: owner, name: owner, role: 'player', email: `${owner}@example.com`, level: 1, xp: 0 }
    : null));
  await app.register(studioRoutes);

  const queue = new Queue<{ buildId: string }>('game-builds', {
    prefix: queuePrefix,
    connection: { url: redisUrl, maxRetriesPerRequest: 1 },
  });
  const headers = { origin, authorization: owner };
  const uploadedKeys: string[] = [];

  try {
    await db.insert(users).values({ id: owner, name: owner, username: owner, email: `${owner}@example.com` });
    await db.insert(studios).values({ id: studioId, name: 'Submit Studio', refCode: `ref-${token}`, status: 'approved' });
    await db.insert(studioMembers).values({ studioId, userId: owner });
    await db.insert(categories).values({ id: categoryId, name: { en: 'Action', vi: 'Hành động' } });
    await db.insert(games).values({
      id: gameId,
      slug: gameId,
      title: { en: 'Submit Game', vi: 'Trò chơi' },
      description: { en: 'Desc', vi: 'Mô tả' },
      categoryId,
      coverUrl: '',
      studioId,
      studioName: 'Submit Studio',
    });

    const payload = Buffer.from('PK\x05\x06' + '\0'.repeat(18));
    const wrongTypeRes = await app.inject({
      method: 'POST', url: `/api/studio/games/${gameId}/builds`, headers, payload: { version: '1.0.0', size: payload.length },
    });
    expect(wrongTypeRes.statusCode).toBe(201);
    const wrongBuildId = wrongTypeRes.json().build.id as string;
    await s3.send(new PutObjectCommand({ Bucket: bucket, Key: `uploads/${wrongBuildId}`, Body: payload, ContentType: 'text/plain' }));
    uploadedKeys.push(`uploads/${wrongBuildId}`);
    expect((await app.inject({ method: 'POST', url: `/api/studio/builds/${wrongBuildId}/submit`, headers })).statusCode).toBe(422);

    const reserved = await app.inject({
      method: 'POST', url: `/api/studio/games/${gameId}/builds`, headers, payload: { version: '1.0.1', size: payload.length },
    });
    expect(reserved.statusCode).toBe(201);
    const { build, uploadUrl, uploadHeaders } = reserved.json() as {
      build: { id: string }; uploadUrl: string; uploadHeaders: Record<string, string>;
    };
    const put = await fetch(uploadUrl, { method: 'PUT', headers: uploadHeaders, body: payload });
    expect(put.status).toBe(200);
    uploadedKeys.push(`uploads/${build.id}`);

    const submitted = await app.inject({ method: 'POST', url: `/api/studio/builds/${build.id}/submit`, headers });
    expect(submitted.statusCode).toBe(200);
    expect(submitted.json().build.status).toBe('uploaded');

    const job = await queue.getJob(build.id);
    expect(job).toBeTruthy();
    expect(job?.id).toBe(build.id);
    expect(job?.data).toEqual({ buildId: build.id });

    const dashboard = await app.inject({ url: '/api/studio', headers });
    expect(dashboard.statusCode).toBe(200);
    expect(dashboard.json().builds.map((b: { id: string }) => b.id)).toEqual(expect.arrayContaining([wrongBuildId, build.id]));
  } finally {
    if (previousPrefix === undefined) delete process.env.BUILD_QUEUE_PREFIX;
    else process.env.BUILD_QUEUE_PREFIX = previousPrefix;
    await app.close();
    await queue.obliterate({ force: true }).catch(() => {});
    await queue.close();
    for (const Key of uploadedKeys) await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key })).catch(() => {});
    s3.destroy();
    await db.delete(games).where(eq(games.id, gameId)).catch(() => {});
    await db.delete(categories).where(eq(categories.id, categoryId)).catch(() => {});
    await db.delete(studios).where(eq(studios.id, studioId)).catch(() => {});
    await db.delete(users).where(eq(users.id, owner)).catch(() => {});
    await close();
  }
});
