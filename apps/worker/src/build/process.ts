import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { connectDatabase } from '@gp/db';
import { games } from '@gp/db/catalog';
import { builds, gameBackendDomains, studios } from '@gp/db/studio';
import { Worker } from 'bullmq';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { readBounded } from './extract.js';
import { inspectBuild } from './inspect.js';

export type BuildWorkerOptions = {
  db: ReturnType<typeof connectDatabase>['db'];
  s3: S3Client;
  bucket: string;
  sdkUrl: string;
  maxBytes: number;
  redisUrl: string;
  queuePrefix?: string;
};

export function createBuildWorker({ db, s3, bucket, sdkUrl, maxBytes, redisUrl, queuePrefix }: BuildWorkerOptions) {
  const worker = new Worker<{ buildId: string }>('game-builds', async (job) => {
    const id = job.data?.buildId;
    if (typeof id !== 'string' || job.id !== id || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(id)) {
      throw new Error('Invalid build job');
    }
    const [build] = await db.update(builds).set({ status: 'checking', updatedAt: new Date() })
      .where(and(eq(builds.id, id), inArray(builds.status, ['uploaded', 'checking']))).returning();
    if (!build) return;
    const finish = async (status: 'rejected' | 'ready_for_review', checks: typeof build.checks) => {
      await db.update(builds).set({ status, checks, updatedAt: new Date() })
        .where(and(eq(builds.id, id), eq(builds.status, 'checking')));
    };
    try {
      const [game] = await db.select({ studioStatus: studios.status }).from(games)
        .innerJoin(studios, eq(studios.id, games.studioId)).where(eq(games.id, build.gameId));
      if (game?.studioStatus !== 'approved') {
        await finish('rejected', [{ id: 'studio', passed: false, detail: 'Studio approval required' }]);
        return;
      }
      if (build.size > maxBytes) {
        await finish('rejected', [{ id: 'size', passed: false, detail: 'ZIP size limit exceeded' }]);
        return;
      }
      const response = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: `uploads/${id}` }));
      const contentType = response.ContentType?.split(';')[0]?.trim().toLowerCase();
      if (!response.Body || response.ContentLength !== build.size || contentType !== 'application/zip') {
        await response.Body?.transformToWebStream().cancel();
        await finish('rejected', [{ id: 'upload', passed: false, detail: 'ZIP size or content type did not match the submission' }]);
        return;
      }
      const bytes = await readBounded(response.Body.transformToWebStream(), build.size);
      if (bytes.length !== build.size) throw new Error('Incomplete archive read');
      const origins = await db.select({ origin: gameBackendDomains.origin }).from(gameBackendDomains)
        .where(eq(gameBackendDomains.gameId, build.gameId)).orderBy(asc(gameBackendDomains.origin));
      const { checks, files, manifest } = await inspectBuild(bytes, {
        sdkUrl, maxBytes, backendOrigins: origins.map(({ origin }) => origin),
      });
      if (!manifest || !files) {
        await finish('rejected', checks);
        return;
      }
      const prefix = `previews/${build.gameId}/${id}/`;
      for (const file of files) {
        await s3.send(new PutObjectCommand({ Bucket: bucket, Key: prefix + file.path, Body: file.bytes }));
      }
      await s3.send(new PutObjectCommand({
        Bucket: bucket, Key: prefix + '__manifest.json', Body: JSON.stringify(manifest), ContentType: 'application/json',
      }));
      await finish('ready_for_review', checks);
    } catch (error) {
      if (job.attemptsMade + 1 >= (job.opts.attempts ?? 1)) {
        await finish('rejected', [{ id: 'processing', passed: false, detail: 'Build processing failed after retries. Submit a new version.' }]);
      }
      throw error;
    }
  }, {
    prefix: queuePrefix,
    connection: { url: redisUrl, maxRetriesPerRequest: null },
  });

  return { worker };
}
