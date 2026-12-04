import { S3Client } from '@aws-sdk/client-s3';
import { Queue } from 'bullmq';
import { connectDatabase, databaseUrl } from '@gp/db';
import { validateHostingConfig } from '@gp/hosting';
import { createBuildWorker } from './build/process.js';
import { createRevenueWorker } from './revenue/allocate.js';
import { createStatsWorker } from './stats/aggregate.js';

const maxBuildMb = Number(process.env.MAX_BUILD_MB ?? 30);
if (!Number.isInteger(maxBuildMb) || maxBuildMb < 1 || maxBuildMb > 200) throw new Error('MAX_BUILD_MB must be an integer from 1 to 200');
const maxBytes = maxBuildMb * 1024 * 1024;
const { sdkUrl } = validateHostingConfig({
  portalOrigin: process.env.PORTAL_ORIGIN ?? 'http://localhost:3000',
  apiOrigin: process.env.API_ORIGIN ?? 'http://localhost:4000',
  sdkUrl: process.env.SDK_URL ?? new URL('/sdk.js', (process.env.GAME_ORIGIN_PATTERN ?? 'http://{gameId}.games.localhost:8787').replace('{gameId}', 'sample')).href,
});
const { db, close } = connectDatabase(databaseUrl());
const bucket = process.env.S3_BUCKET ?? 'game-builds';
const s3 = new S3Client({
  region: 'us-east-1',
  endpoint: process.env.S3_ENDPOINT ?? 'http://127.0.0.1:9000',
  forcePathStyle: true,
  credentials: {
    accessKeyId: process.env.S3_ACCESS_KEY_ID ?? 'gp_local',
    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY ?? 'gp_local_dev',
  },
});
const redisUrl = process.env.REDIS_URL ?? 'redis://127.0.0.1:56379';
const { worker } = createBuildWorker({
  db,
  s3,
  bucket,
  sdkUrl,
  maxBytes,
  redisUrl,
  queuePrefix: process.env.BUILD_QUEUE_PREFIX,
});
const statsQueue = new Queue<{ date?: string }>('daily-stats', {
  prefix: process.env.BUILD_QUEUE_PREFIX,
  connection: { url: redisUrl, maxRetriesPerRequest: null },
});
statsQueue.on('error', (error) => console.error('Stats queue error', error));
const { worker: statsWorker } = createStatsWorker({
  db,
  redisUrl,
  queuePrefix: process.env.BUILD_QUEUE_PREFIX,
});
const { worker: revenueWorker } = createRevenueWorker({
  db,
  redisUrl,
  queuePrefix: process.env.REVENUE_QUEUE_PREFIX ?? process.env.BUILD_QUEUE_PREFIX,
});

worker.on('error', (error) => console.error('Build worker error', error));
worker.on('failed', (job, error) => console.error('Build job failed', job?.id, error));
statsWorker.on('error', (error) => console.error('Stats worker error', error));
statsWorker.on('failed', (job, error) => console.error('Stats job failed', job?.id, error));
revenueWorker.on('error', (error) => console.error('Revenue worker error', error));
revenueWorker.on('failed', (job, error) => console.error('Revenue job failed', job?.id, error));
await Promise.all([
  worker.waitUntilReady(),
  statsWorker.waitUntilReady(),
  revenueWorker.waitUntilReady(),
  statsQueue.upsertJobScheduler('daily-stats-rollup', { pattern: '5 0 * * *' }, { name: 'rollup', data: {} }),
]);
console.log('Build worker ready');

async function shutdown() {
  await Promise.all([worker.close(), statsWorker.close(), revenueWorker.close(), statsQueue.close()]);
  s3.destroy();
  await close();
}
process.once('SIGINT', () => void shutdown());
process.once('SIGTERM', () => void shutdown());
