import { S3Client } from '@aws-sdk/client-s3';
import pino from 'pino';
import { Queue } from 'bullmq';
import { connectDatabase, databaseUrl } from '@gp/db';
import { gameOriginPatternFrom, portalOriginFrom, sdkUrlFrom, storageConfig, validateHostingConfig } from '@gp/hosting';
import { createBuildWorker } from './build/process.js';
import { createRevenueWorker } from './revenue/allocate.js';
import { createStatsWorker } from './stats/aggregate.js';
import { createSyntheticMailer } from './operations/alert.js';
import { workerHeartbeatKey, workerHeartbeatTtl } from './operations/heartbeat.js';
import { probePublishedGames, runSynthetic } from './operations/synthetic.js';

const log = pino({ redact: ['*.authorization', '*.cookie', '*.password'] });

const maxBuildMb = Number(process.env.MAX_BUILD_MB ?? 30);
if (!Number.isInteger(maxBuildMb) || maxBuildMb < 1 || maxBuildMb > 200) throw new Error('MAX_BUILD_MB must be an integer from 1 to 200');
const maxBytes = maxBuildMb * 1024 * 1024;
const { sdkUrl } = validateHostingConfig({ portalOrigin: portalOriginFrom(process.env), sdkUrl: sdkUrlFrom(process.env) });
const { db, close } = connectDatabase(databaseUrl());
const { bucket, client: storage } = storageConfig(process.env);
const s3 = new S3Client(storage);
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
statsQueue.on('error', (err) => log.error({ err }, 'Stats queue error'));
const redis = await statsQueue.client;
const syntheticKey = `${statsQueue.qualifiedName}:synthetic`;
const gamePattern = gameOriginPatternFrom(process.env);
const mail = createSyntheticMailer();
async function synthetic() {
  const errors = await runSynthetic({
    probe: () => probePublishedGames({ db, s3, bucket, sdkUrl, gamePattern }),
    async read() {
      const [failures, alerted] = await redis.hmget(syntheticKey, 'failures', 'alerted');
      return { failures: Number(failures ?? 0), alerted: alerted === '1' };
    },
    async save({ failures, alerted }) {
      await redis.hset(syntheticKey, { failures, alerted: alerted ? 1 : 0 });
    },
    async alert(failures) {
      if (process.env.ALERT_EMAIL) await mail(failures);
      else log.warn('Synthetic check alert recipient is not configured');
    },
  });
  if (errors.length) log.warn({ failures: errors }, 'Synthetic check failed');
  else log.info('Synthetic check passed');
}
const { worker: statsWorker } = createStatsWorker({
  db,
  synthetic,
  redisUrl,
  queuePrefix: process.env.BUILD_QUEUE_PREFIX,
});
const { worker: revenueWorker } = createRevenueWorker({
  db,
  redisUrl,
  queuePrefix: process.env.REVENUE_QUEUE_PREFIX ?? process.env.BUILD_QUEUE_PREFIX,
});

worker.on('error', (err) => log.error({ err }, 'Build worker error'));
worker.on('failed', (job, err) => log.error({ jobId: job?.id, err }, 'Build job failed'));
statsWorker.on('error', (err) => log.error({ err }, 'Stats worker error'));
statsWorker.on('failed', (job, err) => log.error({ jobId: job?.id, err }, 'Stats job failed'));
revenueWorker.on('error', (err) => log.error({ err }, 'Revenue worker error'));
revenueWorker.on('failed', (job, err) => log.error({ jobId: job?.id, err }, 'Revenue job failed'));
await Promise.all([
  worker.waitUntilReady(),
  statsWorker.waitUntilReady(),
  revenueWorker.waitUntilReady(),
  ...(process.env.NODE_ENV === 'production' ? [statsQueue.upsertJobScheduler('synthetic', { pattern: '10 * * * *' }, { name: 'synthetic', data: {} })] : []),
  statsQueue.upsertJobScheduler('catalog-trends', { pattern: '20 * * * *' }, { name: 'catalog-trends', data: {} }),
  statsQueue.upsertJobScheduler('account-purge', { pattern: '15 * * * *' }, { name: 'purge-accounts', data: {} }),
  statsQueue.upsertJobScheduler('daily-stats-rollup', { pattern: '5 0 * * *' }, { name: 'rollup', data: {} }),
]);
const heartbeatKey = workerHeartbeatKey();
const beat = () => redis.set(heartbeatKey, 'ready', { EX: workerHeartbeatTtl });
await beat();
const heartbeat = setInterval(() => { void beat().catch((err) => log.error({ err }, 'Worker heartbeat failed')); }, 10_000);
heartbeat.unref();
log.info('Build worker ready');

async function shutdown() {
  clearInterval(heartbeat);
  await Promise.all([worker.close(), statsWorker.close(), revenueWorker.close()]);
  await redis.del(heartbeatKey).finally(() => statsQueue.close());
  s3.destroy();
  await close();
}
process.once('SIGINT', () => void shutdown());
process.once('SIGTERM', () => void shutdown());
