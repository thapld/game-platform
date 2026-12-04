import { CreateBucketCommand, DeleteBucketCommand, DeleteObjectsCommand, GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { connectDatabase, databaseUrl } from '@gp/db';
import { users } from '@gp/db/auth';
import { categories, games } from '@gp/db/catalog';
import { builds, studioMembers, studios } from '@gp/db/studio';
import { eq, inArray } from 'drizzle-orm';
import Fastify from 'fastify';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { qaRoutes } from '../src/qa/routes.js';

const { db, close } = connectDatabase(databaseUrl());
const origin = 'http://localhost:3000';
const id = `qa-${crypto.randomUUID()}`;
const bucket = id;
const prefix = `previews/${id}/`;
const publicPrefix = `games/${id}/`;
const storage = new S3Client({
  endpoint: process.env.S3_ENDPOINT ?? 'http://127.0.0.1:9000',
  region: 'us-east-1', forcePathStyle: true,
  credentials: {
    accessKeyId: process.env.S3_ACCESS_KEY_ID ?? 'gp_local',
    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY ?? 'gp_local_dev',
  },
});
const app = Fastify();
app.decorate('db', db);
app.decorate('portalOrigin', origin);
app.decorate('portalUser', async (headers) => {
  const role = headers['x-test-role'];
  if (role !== 'player' && role !== 'studio' && role !== 'qa' && role !== 'admin') return null;
  return { role, id, name: 'Reviewer', username: id, email: `${id}@example.test`, xp: 0, level: 1 };
});
void app.register(qaRoutes);
const post = (path: string, payload: object, requestOrigin = origin) => app.inject({
  method: 'POST', url: '/api/qa' + path, payload,
  headers: { origin: requestOrigin, 'x-test-role': 'qa' },
});
const read = (path: string, role = 'qa') => app.inject({
  url: '/api/qa' + path, headers: { 'x-test-role': role },
});
const title = { en: 'QA game', vi: 'Trò chơi QA' };
const checks = ['size', 'archive', 'index', 'sdk', 'links', 'ads'].map((key) => ({ id: key, passed: true }));
const events = ['init', 'loadingStop', 'gameplayStart'] as const;
const makeBuild = (key: string) => db.insert(builds).values({
  id: `${id}-${key}`, version: key, gameId: id, status: 'in_review', size: 100, checks,
});
const url = (key: string) => `/builds/${id}-${key}`;
const object = (Key: string, Body: string) => storage.send(new PutObjectCommand({ Bucket: bucket, Key, Body }));
const listPublic = async () => (await storage.send(new ListObjectsV2Command({
  Bucket: bucket, Prefix: publicPrefix,
}))).Contents?.map(({ Key }) => Key) ?? [];

beforeAll(async () => {
  vi.stubEnv('S3_BUCKET', bucket);
  await storage.send(new CreateBucketCommand({ Bucket: bucket }));
  await db.insert(users).values([
    { id, name: 'Applicant', email: `${id}@example.test`, username: id },
    { id: `${id}-admin`, name: 'Admin', email: `${id}-admin@example.test`, username: `${id}-admin`, role: 'admin' },
  ]);
  await db.insert(studios).values([{ id, name: 'Applicant studio', refCode: id }, {
    id: `${id}-reject`, name: 'Second studio', refCode: `${id}-reject`,
  }]);
  await db.insert(studioMembers).values([{ studioId: id, userId: id }, { studioId: id, userId: `${id}-admin` }]);
  await db.insert(categories).values({ id, name: title });
  await db.insert(games).values({
    id, slug: id, categoryId: id, studioId: id, studioName: 'Applicant studio',
    title, description: title, coverUrl: '',
  });
});

afterAll(async () => {
  try {
    const { Contents } = await storage.send(new ListObjectsV2Command({ Bucket: bucket }));
    if (Contents?.length) await storage.send(new DeleteObjectsCommand({
      Bucket: bucket, Delete: { Objects: Contents.map(({ Key }) => ({ Key })) },
    }));
    await storage.send(new DeleteBucketCommand({ Bucket: bucket }));
    await db.delete(games).where(eq(games.id, id));
    await db.delete(categories).where(eq(categories.id, id));
    await db.delete(studios).where(inArray(studios.id, [id, `${id}-reject`]));
    await db.delete(users).where(inArray(users.id, [id, `${id}-admin`]));
  } finally {
    storage.destroy();
    vi.unstubAllEnvs();
    await app.close();
    await close();
  }
});

test('QA reads require a QA or admin session and mutations require an exact origin', async () => {
  expect((await app.inject('/api/qa/builds')).statusCode).toBe(401);
  expect((await read('/studios', 'player')).statusCode).toBe(403);
  expect((await read('/builds', 'admin')).statusCode).toBe(200);
  expect((await post(`/studios/${id}/review`, { decision: 'approve' }, origin + '.other')).statusCode).toBe(403);
  expect((await read('/builds/%2f/preview')).statusCode).toBe(400);
});

test('studio approval promotes players and preserves administrators', async () => {
  expect((await read('/studios')).json().studios).toContainEqual(expect.objectContaining({ id, status: 'pending' }));
  expect((await post(`/studios/${id}/review`, { decision: 'approve' })).statusCode).toBe(200);
  expect((await db.select({ role: users.role }).from(users).where(inArray(users.id, [id, `${id}-admin`]))))
    .toEqual(expect.arrayContaining([{ role: 'studio' }, { role: 'admin' }]));
  expect((await post(`/studios/${id}/review`, { decision: 'reject' })).statusCode).toBe(409);
  expect((await post(`/studios/${id}-reject/review`, { decision: 'reject' })).json()).toMatchObject({ status: 'rejected' });
});

test('build review requires every static and runtime check and preserves change notes', async () => {
  await makeBuild('changes');
  expect((await read('/builds')).json().builds).toContainEqual(expect.objectContaining({ id: id + '-changes', checks }));
  const review = `${url('changes')}/review`;
  expect((await post(review, { decision: 'approve' })).statusCode).toBe(409);
  await db.update(builds).set({ checks: checks.slice(1), runtimeChecks: [...events] }).where(eq(builds.id, id + '-changes'));
  expect((await post(review, { decision: 'approve' })).statusCode).toBe(409);
  expect((await post(review, { decision: 'changes_requested', notes: 'Fix tutorial' })).json())
    .toMatchObject({ status: 'changes_requested', reviewNotes: 'Fix tutorial' });
  expect((await post(`${url('changes')}/runtime`, { event: 'init' })).statusCode).toBe(409);
});

test('publishing copies manifest assets only and retries cannot replace the live build or notes', async () => {
  await makeBuild('publish');
  const staged = prefix + id + '-publish/';
  const dest = publicPrefix + id + '-publish/';
  await object(staged + 'index.html', 'HTML');
  await object(staged + 'nested/a b.js', 'JS');
  await object(staged + 'ignore.txt', 'private');
  const manifest = JSON.stringify({ files: ['index.html', 'nested/a b.js'], backendOrigins: [] });
  await object(staged + '__manifest.json', manifest);
  const signed = await read(`${url('publish')}/preview`);
  expect(signed.statusCode, signed.body).toBe(200);
  expect(new URL(signed.json().url).origin).not.toBe(origin);
  const invalid = await post(`${url('publish')}/runtime`, { event: 'loadingStart' });
  expect(invalid.statusCode).toBe(400);
  await Promise.all([...events, 'init'].map(async (event) => {
    const response = await post(`${url('publish')}/runtime`, { event });
    expect(response.statusCode, response.body).toBe(200);
  }));
  const review = `${url('publish')}/review`;
  expect((await post(review, { decision: 'approve', notes: 'Passed' })).json())
    .toMatchObject({ status: 'approved', reviewNotes: 'Passed' });
  expect((await post(review, { decision: 'approve', notes: 'Retry' })).json())
    .toMatchObject({ status: 'approved', reviewNotes: 'Passed' });
  expect(await listPublic()).toEqual([dest + '__manifest.json', dest + 'index.html', dest + 'nested/a b.js']);
  const asset = await storage.send(new GetObjectCommand({ Bucket: bucket, Key: dest + 'nested/a b.js' }));
  expect(await asset.Body?.transformToString()).toBe('JS');
  expect((await db.select().from(games).where(eq(games.id, id)))[0])
    .toMatchObject({ status: 'published', liveBuildId: id + '-publish' });
});

test('an invalid manifest or missing staged asset never makes a build live', async () => {
  await makeBuild('invalid');
  const staged = prefix + id + '-invalid/';
  await db.update(builds).set({ runtimeChecks: [...events] }).where(eq(builds.id, id + '-invalid'));
  await object(staged + 'index.html', 'HTML');
  const review = `${url('invalid')}/review`;
  await object(staged + '__manifest.json', JSON.stringify({ files: ['index.html', '../outside'], backendOrigins: [] }));
  expect((await post(review, { decision: 'approve' })).statusCode).toBe(422);
  await object(staged + '__manifest.json', JSON.stringify({ files: ['index.html', 'missing.js'], backendOrigins: [] }));
  expect((await post(review, { decision: 'approve' })).statusCode).toBe(502);
  expect(await listPublic()).not.toContain(publicPrefix + id + '-invalid/__manifest.json');
  expect((await db.select().from(builds).where(eq(builds.id, id + '-invalid')))[0]?.status).toBe('in_review');
});

test('concurrent approval and changes requested commit only one transition', async () => {
  await makeBuild('race');
  const buildId = id + '-race';
  const staged = prefix + buildId + '/';
  await db.update(builds).set({ runtimeChecks: [...events] }).where(eq(builds.id, buildId));
  await object(staged + 'index.html', 'HTML');
  await object(staged + '__manifest.json', JSON.stringify({ files: ['index.html'], backendOrigins: [] }));

  const review = `${url('race')}/review`;
  const [approval, changes] = await Promise.all([
    post(review, { decision: 'approve' }),
    post(review, { decision: 'changes_requested', notes: 'Revise' }),
  ]);
  expect([approval.statusCode, changes.statusCode].sort()).toEqual([200, 409]);
  const [game] = await db.select().from(games).where(eq(games.id, id));
  const [build] = await db.select().from(builds).where(eq(builds.id, buildId));
  const manifestPublished = (await listPublic()).includes(publicPrefix + buildId + '/__manifest.json');
  expect(game?.liveBuildId === buildId).toBe(approval.statusCode === 200);
  expect(manifestPublished).toBe(approval.statusCode === 200);
  expect(build?.status).toBe(approval.statusCode === 200 ? 'approved' : 'changes_requested');
});

test('only admins can delist, roll back and relist a published game', async () => {
  const gameId = `${id}-lifecycle`;
  await db.insert(games).values({
    id: gameId, slug: gameId, title, description: title, categoryId: id,
    studioId: id, coverUrl: '', status: 'published', liveBuildId: `${gameId}-current`,
  });
  await db.insert(builds).values([
    { id: `${gameId}-older`, gameId, size: 1, status: 'approved', version: '1.0', publishedAt: new Date('2026-01-01') },
    { id: `${gameId}-current`, gameId, size: 1, status: 'approved', version: '2.0', publishedAt: new Date('2026-01-02') },
  ]);
  const change = (role: string, action: string, currentBuildId?: string) => app.inject({
    method: 'POST', url: `/api/qa/admin/games/${gameId}/lifecycle`,
    headers: { origin, 'x-test-role': role }, payload: { action, ...(currentBuildId && { currentBuildId }) },
  });
  try {
    expect((await change('qa', 'delist')).statusCode).toBe(403);
    expect((await change('admin', 'delist')).json()).toMatchObject({ status: 'archived', liveBuildId: `${gameId}-current` });
    expect((await change('admin', 'rollback', `${gameId}-current`)).json()).toMatchObject({ status: 'archived', liveBuildId: `${gameId}-older` });
    expect((await change('admin', 'rollback', `${gameId}-current`)).statusCode).toBe(409);
    expect((await change('admin', 'relist')).json()).toMatchObject({ status: 'published', liveBuildId: `${gameId}-older` });
  } finally {
    await db.delete(games).where(eq(games.id, gameId));
  }
});
