import Fastify from 'fastify';
import { expect, test, vi } from 'vitest';
import { studioRoutes } from '../src/studio/routes.js';

// An empty ZIP archive: just the end-of-central-directory record.
const emptyZip = Buffer.from('PK\x05\x06' + '\0'.repeat(18), 'latin1');

async function multipartBody(version: string | undefined, file?: { name: string; type: string; data: Uint8Array }) {
  const form = new FormData();
  if (version !== undefined) form.append('version', version);
  if (file) form.append('file', new Blob([new Uint8Array(file.data)], { type: file.type }), file.name);
  const encoded = new Response(form);
  return {
    payload: Buffer.from(await encoded.arrayBuffer()),
    headers: { 'content-type': encoded.headers.get('content-type')! },
  };
}

test('studio reads require a verified session and writes require the exact portal origin', async () => {
  const app = Fastify();
  app.decorate('portalOrigin', 'https://portal.example');
  app.decorate('portalUser', async () => null);
  try {
    await app.register(studioRoutes);
    expect((await app.inject('/api/studio')).statusCode).toBe(401);
    expect((await app.inject({
      method: 'POST', url: '/api/studio', headers: { origin: 'https://portal.example/' }, payload: { name: 'New studio' },
    })).statusCode).toBe(403);
    expect((await app.inject({
      method: 'POST', url: '/api/studio', headers: { origin: 'https://portal.example' }, payload: { name: 'New studio' },
    })).statusCode).toBe(401);
    // Build uploads are rejected before any multipart parsing or storage write.
    const upload = await multipartBody('1.0.0', { name: 'build.zip', type: 'application/zip', data: emptyZip });
    expect((await app.inject({
      method: 'POST', url: '/api/studio/games/any-game/builds', ...upload,
      headers: { ...upload.headers, origin: 'https://portal.example' },
    })).statusCode).toBe(401);
    expect((await app.inject({
      method: 'POST', url: '/api/studio/games/any-game/builds', ...upload,
      headers: { ...upload.headers, origin: 'https://evil.example' },
    })).statusCode).toBe(403);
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

test('studio approval and membership guard game management and build uploads', async () => {
  const { randomUUID } = await import('node:crypto');
  const { connectDatabase, databaseUrl } = await import('@gp/db');
  const { categories, games } = await import('@gp/db/catalog');
  const { users } = await import('@gp/db/auth');
  const { studioAgreements, studios } = await import('@gp/db/studio');
  const { eq, inArray } = await import('drizzle-orm');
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

    const requestStudio = { method: 'POST', url: '/api/studio', headers, payload: { name: 'Mobile Games' } } as const;
    expect((await app.inject(requestStudio)).statusCode).toBe(400);
    const created = await app.inject({ ...requestStudio, payload: { ...requestStudio.payload, agreementVersion: '2026-12-04' } });
    expect(created.statusCode).toBe(201);
    studioId = created.json().studio.id as string;
    expect(created.json().studio.status).toBe('pending');
    expect(await db.select().from(studioAgreements).where(eq(studioAgreements.studioId, studioId)))
      .toMatchObject([{ acceptedBy: owner, version: '2026-12-04', acceptedAt: expect.any(Date) }]);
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
    const upload = await multipartBody('1.0.0', { name: 'build.zip', type: 'application/zip', data: emptyZip });
    const uploadTo = (url: string, authorization: string) => app.inject({
      method: 'POST', url, ...upload, headers: { ...upload.headers, origin, authorization },
    });
    expect((await uploadTo(gameUrl + '/builds', outsider)).statusCode).toBe(404);
    expect((await uploadTo('/api/studio/games/missing-game/builds', owner)).statusCode).toBe(404);
    expect((await app.inject({
      method: 'POST', url: gameUrl + '/builds', headers, payload: { version: '1.0.0', size: 100 },
    })).statusCode).toBe(415);
    expect((await app.inject({ url: '/api/studio', headers })).json().builds).toEqual([]);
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

test('build uploads stream into S3 storage, enforce size and type, remove partial objects and enqueue the build job', async () => {
  const { randomUUID } = await import('node:crypto');
  const { request: httpRequest } = await import('node:http');
  const {
    CreateBucketCommand, DeleteBucketCommand, DeleteObjectCommand, HeadObjectCommand, ListMultipartUploadsCommand,
    ListObjectsV2Command, PutObjectCommand, S3Client, S3ServiceException,
  } = await import('@aws-sdk/client-s3');
  const { Queue } = await import('bullmq');
  const { connectDatabase, databaseUrl } = await import('@gp/db');
  const { users } = await import('@gp/db/auth');
  const { categories, games } = await import('@gp/db/catalog');
  const { builds, studioMembers, studios } = await import('@gp/db/studio');
  const { storageConfig } = await import('@gp/hosting');
  const { and, eq, inArray } = await import('drizzle-orm');

  const token = randomUUID().slice(0, 12);
  const queuePrefix = `gp-api-test-${token}`;
  // A dedicated bucket proves that failed uploads leave no object or multipart upload behind.
  const bucket = `studio-upload-${token}`;
  vi.stubEnv('BUILD_QUEUE_PREFIX', queuePrefix);
  vi.stubEnv('S3_BUCKET', bucket);
  vi.stubEnv('MAX_BUILD_MB', '6');
  const mb = 1024 * 1024;

  const owner = `studio-sub-${token}`;
  const outsider = `studio-out-${token}`;
  const studioId = `studio-sub-${token}`;
  const categoryId = `cat-sub-${token}`;
  const gameId = `game-sub-${token}`;
  const origin = 'https://portal.example';
  const redisUrl = process.env.REDIS_URL ?? 'redis://127.0.0.1:56379';
  const s3 = new S3Client(storageConfig(process.env).client);
  const listObjects = async () => (await s3.send(new ListObjectsV2Command({ Bucket: bucket }))).Contents?.map(({ Key }) => Key) ?? [];
  const listMultipart = async () => (await s3.send(new ListMultipartUploadsCommand({ Bucket: bucket }))).Uploads?.map(({ Key }) => Key) ?? [];
  async function waitFor(check: () => Promise<boolean>) {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (await check()) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error('Condition not reached');
  }

  const { db, close } = connectDatabase(databaseUrl());
  const app = Fastify();
  app.decorate('db', db);
  app.decorate('portalOrigin', origin);
  app.decorate('portalUser', async (headers) => {
    const id = headers.authorization;
    if (id !== owner && id !== outsider) return null;
    return { id, username: id, name: id, role: 'player', email: `${id}@example.com`, level: 1, xp: 0 };
  });
  const queue = new Queue<{ buildId: string }>('game-builds', {
    prefix: queuePrefix,
    connection: { url: redisUrl, maxRetriesPerRequest: 1 },
  });
  const url = `/api/studio/games/${gameId}/builds`;
  const send = async (body: Awaited<ReturnType<typeof multipartBody>>, authorization?: string) => app.inject({
    method: 'POST', url, ...body,
    headers: { ...body.headers, origin, ...(authorization ? { authorization } : {}) },
  });
  const versions = async (version: string) => db.select({ id: builds.id }).from(builds)
    .where(and(eq(builds.gameId, gameId), eq(builds.version, version)));

  try {
    await s3.send(new CreateBucketCommand({ Bucket: bucket }));
    await app.register(studioRoutes);
    const { catalogRoutes } = await import('../src/catalog/routes.js');
    await app.register(catalogRoutes);
    await db.insert(users).values([owner, outsider].map((id) => ({ id, name: id, username: id, email: `${id}@example.com` })));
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
    const zipFile = (data: Uint8Array) => ({ name: 'build.zip', type: 'application/zip', data });
    const valid = await multipartBody('1.0.1', zipFile(emptyZip));

    // Unauthorized: no session, or a user outside the owning studio.
    expect((await send(valid)).statusCode).toBe(401);
    expect((await send(valid, outsider)).statusCode).toBe(404);

    // Wrong type: non-ZIP MIME/extension, or a .zip name whose bytes are not a ZIP archive.
    const text = await send(await multipartBody('1.0.1', { name: 'build.txt', type: 'text/plain', data: Buffer.from('hello') }), owner);
    expect(text.statusCode).toBe(415);
    const disguised = await send(await multipartBody('1.0.1', zipFile(Buffer.from('<html>'))), owner);
    expect(disguised.statusCode).toBe(415);
    expect((await send(await multipartBody(undefined, zipFile(emptyZip)), owner)).statusCode).toBe(400);
    expect((await send(await multipartBody('bad version!', zipFile(emptyZip)), owner)).statusCode).toBe(400);

    // Oversize: 7 MB against a 6 MB limit. The first 5 MB part reaches storage as a
    // multipart upload before the limit trips, so cleanup must abort it.
    const large = Buffer.alloc(7 * mb);
    Buffer.from('PK\x03\x04', 'latin1').copy(large);
    const oversize = await send(await multipartBody('1.0.1', zipFile(large)), owner);
    expect(oversize.statusCode).toBe(413);
    expect(oversize.json().message).toBe('Build exceeds the upload size limit');
    expect(await listObjects()).toEqual([]);
    expect(await listMultipart()).toEqual([]);
    expect(await versions('1.0.1')).toEqual([]);

    // Cancelled mid-stream: the client disconnects after the first part reached storage.
    await app.listen({ host: '127.0.0.1', port: 0 });
    const address = app.server.address();
    if (!address || typeof address === 'string') throw new Error('Server address unavailable');
    const boundary = `gp-cancel-${token}`;
    const cancelled = httpRequest({
      host: '127.0.0.1', port: address.port, method: 'POST', path: url,
      headers: { origin, authorization: owner, 'content-type': `multipart/form-data; boundary=${boundary}` },
    });
    cancelled.on('error', () => {});
    cancelled.write(`--${boundary}\r\nContent-Disposition: form-data; name="version"\r\n\r\n2.0.0\r\n`
      + `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="build.zip"\r\nContent-Type: application/zip\r\n\r\n`);
    const partial = Buffer.alloc(5.5 * mb);
    Buffer.from('PK\x03\x04', 'latin1').copy(partial);
    cancelled.write(partial);
    await waitFor(async () => (await listMultipart()).length === 1);
    cancelled.destroy();
    await waitFor(async () => (await listMultipart()).length === 0);
    expect(await listObjects()).toEqual([]);
    expect(await versions('2.0.0')).toEqual([]);

    // Happy path: the archive is stored, the build row is created and the job is queued.
    const created = await send(valid, owner);
    expect(created.statusCode).toBe(201);
    const { build } = created.json() as { build: { id: string; status: string; size: number; version: string } };
    expect(build).toMatchObject({ status: 'uploaded', size: emptyZip.length, version: '1.0.1' });
    const stored = await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: `uploads/${build.id}` }));
    expect(stored.ContentLength).toBe(emptyZip.length);
    expect(stored.ContentType).toBe('application/zip');
    expect(await listObjects()).toEqual([`uploads/${build.id}`]);
    const job = await queue.getJob(build.id);
    expect(job?.id).toBe(build.id);
    expect(job?.data).toEqual({ buildId: build.id });

    // The storage honours conditional writes, so an uploaded build can never be overwritten.
    const overwrite = await s3.send(new PutObjectCommand({
      Bucket: bucket, Key: `uploads/${build.id}`, Body: 'replaced', IfNoneMatch: '*',
    })).then(() => 200, (error: unknown) => error instanceof S3ServiceException ? error.$metadata.httpStatusCode : error);
    expect(overwrite).toBe(412);

    // Same version again is a conflict and stores nothing new.
    expect((await send(valid, owner)).statusCode).toBe(409);
    expect(await listObjects()).toEqual([`uploads/${build.id}`]);

    // Retrying the queue hand-off is limited to members and keeps the deterministic job ID.
    const submit = (authorization: string) => app.inject({
      method: 'POST', url: `/api/studio/builds/${build.id}/submit`, headers: { origin, authorization },
    });
    expect((await submit(outsider)).statusCode).toBe(404);
    const retried = await submit(owner);
    expect(retried.statusCode).toBe(200);
    expect(retried.json().build.status).toBe('uploaded');
    expect((await queue.getJobs()).map(({ id }) => id)).toEqual([build.id]);

    const dashboard = await app.inject({ url: '/api/studio', headers: { authorization: owner } });
    expect(dashboard.json().builds.map((b: { id: string }) => b.id)).toEqual([build.id]);

    const { default: sharp } = await import('sharp');
    const image = await sharp({ create: { width: 1280, height: 720, channels: 3, background: '#126d7f' } }).png().toBuffer();
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(image)], { type: 'image/png' }), 'cover.png');
    const upload = new Response(form);
    const response = await app.inject({
      method: 'POST', url: `/api/studio/games/${gameId}/cover`,
      payload: Buffer.from(await upload.arrayBuffer()),
      headers: { 'content-type': upload.headers.get('content-type')!, origin, authorization: owner },
    });
    expect(response.statusCode, response.body).toBe(201);
    const { coverVariants } = response.json();
    for (const width of [320, 640, 1280]) {
      const cover = await app.inject(coverVariants[width]);
      expect(cover.headers['content-type']).toBe('image/webp');
      expect(await sharp(cover.rawPayload).metadata()).toMatchObject({ width, format: 'webp' });
    }
  } finally {
    vi.unstubAllEnvs();
    await app.close();
    await queue.obliterate({ force: true }).catch(() => {});
    await queue.close();
    for (const Key of await listObjects().catch(() => [])) {
      if (Key) await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key })).catch(() => {});
    }
    await s3.send(new DeleteBucketCommand({ Bucket: bucket })).catch(() => {});
    s3.destroy();
    await db.delete(games).where(eq(games.id, gameId)).catch(() => {});
    await db.delete(categories).where(eq(categories.id, categoryId)).catch(() => {});
    await db.delete(studios).where(eq(studios.id, studioId)).catch(() => {});
    await db.delete(users).where(inArray(users.id, [owner, outsider])).catch(() => {});
    await close();
  }
}, 60_000);

test('GET /api/studio/games/:gameId, PATCH settings, and POST retry-checks enforce guards, partial updates, and queue boundaries', async () => {
  const { randomUUID } = await import('node:crypto');
  const { Queue } = await import('bullmq');
  const { connectDatabase, databaseUrl } = await import('@gp/db');
  const { users } = await import('@gp/db/auth');
  const { categories, games } = await import('@gp/db/catalog');
  const { builds, studioMembers, studios } = await import('@gp/db/studio');
  const { eq, inArray } = await import('drizzle-orm');

  const token = randomUUID().slice(0, 12);
  const queuePrefix = `gp-s2-test-${token}`;
  vi.stubEnv('BUILD_QUEUE_PREFIX', queuePrefix);
  const owner = `s2-owner-${token}`;
  const outsider = `s2-other-${token}`;
  const studioId = `s2-studio-${token}`;
  const otherStudioId = `s2-other-studio-${token}`;
  const categoryId = `s2-cat-${token}`;
  const gameId = `s2-game-${token}`;
  const otherGameId = `s2-other-game-${token}`;
  const buildOld = `s2-b1-${token}`;
  const buildNew = `s2-b2-${token}`;
  const buildReady = `s2-b3-${token}`;
  const buildOther = `s2-bo-${token}`;
  const origin = 'https://portal.example';
  const redisUrl = process.env.REDIS_URL ?? 'redis://127.0.0.1:56379';

  const { db, close } = connectDatabase(databaseUrl());
  const queue = new Queue<{ buildId: string }>('game-builds', {
    prefix: queuePrefix,
    connection: { url: redisUrl, maxRetriesPerRequest: 1 },
  });
  const app = Fastify();
  app.decorate('db', db);
  app.decorate('portalOrigin', origin);
  app.decorate('portalUser', async (headers) => {
    const id = headers.authorization;
    if (id !== owner && id !== outsider) return null;
    return { id, username: id, name: id, role: 'player', email: `${id}@example.com`, level: 1, xp: 0 };
  });

  try {
    await app.register(studioRoutes);
    await db.insert(users).values([owner, outsider].map((id) => ({ id, name: id, username: id, email: `${id}@example.com` })));
    await db.insert(studios).values([
      { id: studioId, name: 'S2 Studio', refCode: `ref-${token}`, status: 'approved' },
      { id: otherStudioId, name: 'Other Studio', refCode: `refo-${token}`, status: 'pending' },
    ]);
    await db.insert(studioMembers).values([
      { studioId, userId: owner },
      { studioId: otherStudioId, userId: outsider },
    ]);
    await db.insert(categories).values({ id: categoryId, name: { en: 'Action', vi: 'Hành động' } });
    await db.insert(games).values([
      {
        id: gameId, slug: gameId,
        title: { en: 'S2 Game', vi: 'Game S2' }, description: { en: 'Desc', vi: 'Mô tả' },
        categoryId, coverUrl: '', studioId, studioName: 'S2 Studio',
      },
      {
        id: otherGameId, slug: otherGameId,
        title: { en: 'Other Game', vi: 'Game khác' }, description: { en: 'Desc', vi: 'Mô tả' },
        categoryId, coverUrl: '', studioId: otherStudioId, studioName: 'Other Studio',
      },
    ]);
    const t1 = new Date('2026-12-01T00:00:00Z');
    const t2 = new Date('2026-12-02T00:00:00Z');
    const t3 = new Date('2026-12-03T00:00:00Z');
    await db.insert(builds).values([
      { id: buildOld, gameId, version: '1.0.0', size: 100, status: 'uploaded', createdAt: t1, updatedAt: t1 },
      { id: buildNew, gameId, version: '1.0.1', size: 120, status: 'uploaded', createdAt: t2, updatedAt: t2 },
      { id: buildReady, gameId, version: '1.0.2', size: 140, status: 'ready_for_review', createdAt: t3, updatedAt: t3 },
      { id: buildOther, gameId: otherGameId, version: '1.0.0', size: 100, status: 'uploaded', createdAt: t3, updatedAt: t3 },
    ]);

    // Guards on GET /api/studio/games/:gameId.
    expect((await app.inject({ url: `/api/studio/games/${gameId}` })).statusCode).toBe(401);
    expect((await app.inject({ url: `/api/studio/games/${otherGameId}`, headers: { authorization: outsider } })).statusCode).toBe(403);
    expect((await app.inject({ url: `/api/studio/games/${gameId}`, headers: { authorization: outsider } })).statusCode).toBe(404);
    expect((await app.inject({ url: `/api/studio/games/missing-game`, headers: { authorization: owner } })).statusCode).toBe(404);

    const detail = await app.inject({ url: `/api/studio/games/${gameId}`, headers: { authorization: owner } });
    expect(detail.statusCode).toBe(200);
    expect(detail.headers['cache-control']).toBe('private, no-store');
    expect(detail.json()).toMatchObject({
      game: { id: gameId, slug: gameId },
      settings: { displayMode: 'landscape', prerollEnabled: true, rewardedEnabled: true },
      maxBuildBytes: expect.any(Number),
    });
    expect(detail.json().builds.map((b: { id: string }) => b.id)).toEqual([buildReady, buildNew, buildOld]);

    // Guards on PATCH /api/studio/games/:gameId/settings.
    expect((await app.inject({
      method: 'PATCH', url: `/api/studio/games/${gameId}/settings`, headers: { origin }, payload: { displayMode: 'portrait' },
    })).statusCode).toBe(401);
    expect((await app.inject({
      method: 'PATCH', url: `/api/studio/games/${gameId}/settings`,
      headers: { origin: 'https://evil.example', authorization: owner }, payload: { displayMode: 'portrait' },
    })).statusCode).toBe(403);
    expect((await app.inject({
      method: 'PATCH', url: `/api/studio/games/${otherGameId}/settings`,
      headers: { origin, authorization: outsider }, payload: { displayMode: 'portrait' },
    })).statusCode).toBe(403);
    expect((await app.inject({
      method: 'PATCH', url: `/api/studio/games/${gameId}/settings`,
      headers: { origin, authorization: outsider }, payload: { displayMode: 'portrait' },
    })).statusCode).toBe(404);
    expect((await app.inject({
      method: 'PATCH', url: `/api/studio/games/missing-game/settings`,
      headers: { origin, authorization: owner }, payload: { displayMode: 'portrait' },
    })).statusCode).toBe(404);

    // Invalid payloads rejected with 400.
    for (const bad of [{}, { extra: true }, { prerollEnabled: 'false' }, { displayMode: 'square' }]) {
      expect((await app.inject({
        method: 'PATCH', url: `/api/studio/games/${gameId}/settings`,
        headers: { origin, authorization: owner }, payload: bad,
      })).statusCode).toBe(400);
    }

    // Partial updates preserve untouched fields and support explicit false.
    const p1 = await app.inject({
      method: 'PATCH', url: `/api/studio/games/${gameId}/settings`,
      headers: { origin, authorization: owner }, payload: { displayMode: 'portrait' },
    });
    expect(p1.statusCode).toBe(200);
    expect(p1.json()).toEqual({ settings: { displayMode: 'portrait', prerollEnabled: true, rewardedEnabled: true } });

    const p2 = await app.inject({
      method: 'PATCH', url: `/api/studio/games/${gameId}/settings`,
      headers: { origin, authorization: owner }, payload: { prerollEnabled: false },
    });
    expect(p2.statusCode).toBe(200);
    expect(p2.json()).toEqual({ settings: { displayMode: 'portrait', prerollEnabled: false, rewardedEnabled: true } });

    const [p3, p4] = await Promise.all([
      app.inject({
        method: 'PATCH', url: `/api/studio/games/${gameId}/settings`,
        headers: { origin, authorization: owner }, payload: { displayMode: 'adaptive' },
      }),
      app.inject({
        method: 'PATCH', url: `/api/studio/games/${gameId}/settings`,
        headers: { origin, authorization: owner }, payload: { rewardedEnabled: false },
      }),
    ]);
    expect(p3.statusCode).toBe(200);
    expect(p4.statusCode).toBe(200);

    // PUT metadata keeps saved settings intact.
    const putRes = await app.inject({
      method: 'PUT', url: `/api/studio/games/${gameId}`,
      headers: { origin, authorization: owner },
      payload: {
        title: { en: 'S2 Updated', vi: 'S2 Cập nhật' },
        description: { en: 'Desc 2', vi: 'Mô tả 2' },
        categoryId, coverUrl: '',
      },
    });
    expect(putRes.statusCode).toBe(200);
    const afterPut = await app.inject({ url: `/api/studio/games/${gameId}`, headers: { authorization: owner } });
    expect(afterPut.json().settings).toEqual({ displayMode: 'adaptive', prerollEnabled: false, rewardedEnabled: false });

    // POST /api/studio/builds/:buildId/retry-checks: only re-enqueues uploaded builds.
    expect((await app.inject({
      method: 'POST', url: `/api/studio/builds/${buildNew}/retry-checks`,
      headers: { origin, authorization: outsider },
    })).statusCode).toBe(404);
    expect((await app.inject({
      method: 'POST', url: `/api/studio/builds/${buildOther}/retry-checks`,
      headers: { origin, authorization: outsider },
    })).statusCode).toBe(403);

    const retryReady = await app.inject({
      method: 'POST', url: `/api/studio/builds/${buildReady}/retry-checks`,
      headers: { origin, authorization: owner },
    });
    expect(retryReady.statusCode).toBe(200);
    expect(retryReady.json().build.status).toBe('ready_for_review');
    expect(await queue.getJob(buildReady)).toBeUndefined();

    const retryUploaded = await app.inject({
      method: 'POST', url: `/api/studio/builds/${buildNew}/retry-checks`,
      headers: { origin, authorization: owner },
    });
    expect(retryUploaded.statusCode).toBe(200);
    expect(retryUploaded.json().build.status).toBe('uploaded');
    expect((await queue.getJob(buildNew))?.data).toEqual({ buildId: buildNew });
  } finally {
    vi.unstubAllEnvs();
    await app.close();
    await queue.obliterate({ force: true }).catch(() => {});
    await queue.close();
    await db.delete(games).where(inArray(games.id, [gameId, otherGameId])).catch(() => {});
    await db.delete(categories).where(eq(categories.id, categoryId)).catch(() => {});
    await db.delete(studios).where(inArray(studios.id, [studioId, otherStudioId])).catch(() => {});
    await db.delete(users).where(inArray(users.id, [owner, outsider])).catch(() => {});
    await close();
  }
}, 60_000);

test('POST /api/studio/builds/:buildId/retry-checks returns 503 when enqueue fails', async () => {
  const { randomUUID } = await import('node:crypto');
  const { Queue } = await import('bullmq');
  const { connectDatabase, databaseUrl } = await import('@gp/db');
  const { users } = await import('@gp/db/auth');
  const { categories, games } = await import('@gp/db/catalog');
  const { builds, studioMembers, studios } = await import('@gp/db/studio');
  const { eq } = await import('drizzle-orm');

  const token = randomUUID().slice(0, 12);
  vi.stubEnv('BUILD_QUEUE_PREFIX', `gp-s2-qerr-${token}`);
  const owner = `s2-qerr-owner-${token}`;
  const studioId = `s2-qerr-studio-${token}`;
  const categoryId = `s2-qerr-cat-${token}`;
  const gameId = `s2-qerr-game-${token}`;
  const buildId = `s2-qerr-build-${token}`;
  const origin = 'https://portal.example';
  const addSpy = vi.spyOn(Queue.prototype, 'add').mockRejectedValue(new Error('Queue unavailable'));

  const { db, close } = connectDatabase(databaseUrl());
  const app = Fastify();
  app.decorate('db', db);
  app.decorate('portalOrigin', origin);
  app.decorate('portalUser', async () => ({
    id: owner, username: owner, name: owner, role: 'player', email: `${owner}@example.com`, level: 1, xp: 0,
  }));

  try {
    await app.register(studioRoutes);
    await db.insert(users).values({ id: owner, name: owner, username: owner, email: `${owner}@example.com` });
    await db.insert(studios).values({ id: studioId, name: 'Err Studio', refCode: `refe-${token}`, status: 'approved' });
    await db.insert(studioMembers).values({ studioId, userId: owner });
    await db.insert(categories).values({ id: categoryId, name: { en: 'Puzzle', vi: 'Giải đố' } });
    await db.insert(games).values({
      id: gameId, slug: gameId, title: { en: 'Err Game', vi: 'Lỗi' }, description: { en: 'D', vi: 'M' },
      categoryId, coverUrl: '', studioId, studioName: 'Err Studio',
    });
    await db.insert(builds).values({ id: buildId, gameId, version: '1.0.0', size: 100, status: 'uploaded' });

    const res = await app.inject({
      method: 'POST', url: `/api/studio/builds/${buildId}/retry-checks`,
      headers: { origin, authorization: owner },
    });
    expect(res.statusCode).toBe(503);
    expect(addSpy).toHaveBeenCalledOnce();
  } finally {
    addSpy.mockRestore();
    vi.unstubAllEnvs();
    await app.close();
    await db.delete(games).where(eq(games.id, gameId)).catch(() => {});
    await db.delete(categories).where(eq(categories.id, categoryId)).catch(() => {});
    await db.delete(studios).where(eq(studios.id, studioId)).catch(() => {});
    await db.delete(users).where(eq(users.id, owner)).catch(() => {});
    await close();
  }
}, 30_000);
