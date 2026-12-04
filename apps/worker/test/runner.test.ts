import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import {
  CreateBucketCommand, DeleteObjectCommand, GetObjectCommand, HeadBucketCommand,
  ListObjectsV2Command, PutObjectCommand, S3Client, S3ServiceException,
} from '@aws-sdk/client-s3';
import { connectDatabase, databaseUrl } from '@gp/db';
import { categories, games } from '@gp/db/catalog';
import { builds, gameBackendDomains, studios } from '@gp/db/studio';
import { manifestSchema } from '@gp/hosting';
import { Queue } from 'bullmq';
import { eq } from 'drizzle-orm';
import { strToU8, zipSync } from 'fflate';
import { createBuildWorker } from '../src/build/process.js';

const dbUrl = databaseUrl();
const redisUrl = process.env.REDIS_URL ?? 'redis://127.0.0.1:56379';
const bucket = process.env.S3_BUCKET ?? 'game-builds';
const endpoint = process.env.S3_ENDPOINT ?? 'http://127.0.0.1:9000';
const accessKeyId = process.env.S3_ACCESS_KEY_ID ?? 'gp_local';
const secretAccessKey = process.env.S3_SECRET_ACCESS_KEY ?? 'gp_local_dev';
const sdkUrl = process.env.SDK_URL ?? 'http://sample.games.localhost:8787/sdk.js';

function zipBuffer(files: Record<string, string>) {
  return Buffer.from(zipSync(Object.fromEntries(
    Object.entries(files).map(([path, source]) => [path, strToU8(source)]),
  )));
}

test('build worker validates uploads, stages previews with manifest last, and never writes public games/', async () => {
  const token = randomUUID().slice(0, 12);
  const prefix = process.env.BUILD_QUEUE_PREFIX ?? `gp-test-${token}`;
  const studioId = `worker-studio-${token}`;
  const categoryId = `worker-cat-${token}`;
  const gameId = `worker-game-${token}`;
  const validBuildId = `worker-valid-${token}`;
  const invalidBuildId = `worker-invalid-${token}`;
  const missingBuildId = `worker-missing-${token}`;
  const backendOrigin = 'https://game-api.example';

  const { db, close } = connectDatabase(dbUrl);
  const s3 = new S3Client({
    region: 'us-east-1',
    endpoint,
    forcePathStyle: true,
    credentials: { accessKeyId, secretAccessKey },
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

  const queue = new Queue<{ buildId: string }>('game-builds', {
    prefix,
    connection: { url: redisUrl, maxRetriesPerRequest: 1 },
  });
  const runtime = createBuildWorker({
    db,
    s3,
    bucket,
    sdkUrl,
    maxBytes: 30 * 1024 * 1024,
    redisUrl,
    queuePrefix: prefix,
  });

  const uploadedKeys: string[] = [];
  const waitForStatus = async (buildId: string, expected: string[]) => {
    for (let i = 0; i < 60; i += 1) {
      const [row] = await db.select().from(builds).where(eq(builds.id, buildId));
      if (row && expected.includes(row.status)) return row;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`Timed out waiting for build ${buildId} status`);
  };

  try {
    await runtime.worker.waitUntilReady();
    await queue.waitUntilReady();

    await db.insert(studios).values({ id: studioId, name: 'Worker Studio', refCode: `ref-${token}`, status: 'approved' });
    await db.insert(categories).values({ id: categoryId, name: { en: 'Action', vi: 'Hành động' } });
    await db.insert(games).values({
      id: gameId,
      slug: gameId,
      title: { en: 'Worker Game', vi: 'Trò chơi Worker' },
      description: { en: 'Test', vi: 'Thử' },
      categoryId,
      coverUrl: '',
      studioId,
      studioName: 'Worker Studio',
    });
    await db.insert(gameBackendDomains).values({ gameId, origin: backendOrigin });

    const validZip = zipBuffer({
      'index.html': `<!doctype html><script src="${sdkUrl}"></script><script src="game.js"></script>`,
      'game.js': `fetch("${backendOrigin}/state");`,
    });
    const invalidZip = zipBuffer({
      'folder/index.html': `<!doctype html><script src="${sdkUrl}"></script>`,
    });

    await db.insert(builds).values([
      { id: validBuildId, gameId, version: '1.0.0', size: validZip.length, status: 'uploaded' },
      { id: invalidBuildId, gameId, version: '1.0.1', size: invalidZip.length, status: 'uploaded' },
      { id: missingBuildId, gameId, version: '1.0.2', size: 128, status: 'uploaded' },
    ]);

    await s3.send(new PutObjectCommand({ Bucket: bucket, Key: `uploads/${validBuildId}`, Body: validZip, ContentType: 'application/zip' }));
    uploadedKeys.push(`uploads/${validBuildId}`);
    await s3.send(new PutObjectCommand({ Bucket: bucket, Key: `uploads/${invalidBuildId}`, Body: invalidZip, ContentType: 'application/zip' }));
    uploadedKeys.push(`uploads/${invalidBuildId}`);

    await queue.add('check', { buildId: validBuildId }, { jobId: validBuildId });
    await queue.add('check', { buildId: invalidBuildId }, { jobId: invalidBuildId });
    await queue.add('check', { buildId: missingBuildId }, { jobId: missingBuildId, attempts: 1 });

    const validRow = await waitForStatus(validBuildId, ['ready_for_review', 'rejected']);
    assert.equal(validRow.status, 'ready_for_review');
    assert.equal(validRow.checks.every((c) => c.passed), true);

    const previewPrefix = `previews/${gameId}/${validBuildId}/`;
    const listedPreview = await s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: previewPrefix }));
    const previewObjects = listedPreview.Contents ?? [];
    assert.deepEqual(
      previewObjects.map((o) => o.Key).sort(),
      [`${previewPrefix}__manifest.json`, `${previewPrefix}game.js`, `${previewPrefix}index.html`],
    );
    uploadedKeys.push(...previewObjects.map((o) => o.Key!));

    const manifestObj = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: `${previewPrefix}__manifest.json` }));
    const manifest = manifestSchema.parse(JSON.parse(await manifestObj.Body!.transformToString()));
    assert.deepEqual(manifest, {
      files: ['index.html', 'game.js'],
      backendOrigins: [backendOrigin],
    });
    const indexObj = previewObjects.find((o) => o.Key === `${previewPrefix}index.html`);
    const manifestMeta = previewObjects.find((o) => o.Key === `${previewPrefix}__manifest.json`);
    assert.ok(manifestMeta?.LastModified && indexObj?.LastModified);
    assert.ok(manifestMeta.LastModified.getTime() >= indexObj.LastModified.getTime());

    const invalidRow = await waitForStatus(invalidBuildId, ['ready_for_review', 'rejected']);
    assert.equal(invalidRow.status, 'rejected');
    assert.equal(invalidRow.checks.find((c) => c.id === 'index')?.passed, false);
    const invalidPreview = await s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: `previews/${gameId}/${invalidBuildId}/` }));
    assert.equal(invalidPreview.Contents?.length ?? 0, 0);

    const missingRow = await waitForStatus(missingBuildId, ['ready_for_review', 'rejected']);
    assert.equal(missingRow.status, 'rejected');
    assert.equal(missingRow.checks.find((c) => c.id === 'processing')?.passed, false);

    const publicObjects = await s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: `games/${gameId}/` }));
    assert.equal(publicObjects.Contents?.length ?? 0, 0);
  } finally {
    await runtime.worker.close();
    await queue.obliterate({ force: true }).catch(() => {});
    await queue.close();
    for (const Key of uploadedKeys) {
      await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key })).catch(() => {});
    }
    s3.destroy();
    await db.delete(games).where(eq(games.id, gameId)).catch(() => {});
    await db.delete(categories).where(eq(categories.id, categoryId)).catch(() => {});
    await db.delete(studios).where(eq(studios.id, studioId)).catch(() => {});
    await close();
  }
});
