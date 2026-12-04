import { Queue, RedisConnection } from 'bullmq';

export function revenueQueue() {
  let queue: Queue<{ importId: string }> | undefined;
  return {
    async enqueue(importId: string) {
      if (!queue) {
        const created = new Queue<{ importId: string }>('revenue-allocations', {
          prefix: process.env.REVENUE_QUEUE_PREFIX ?? process.env.BUILD_QUEUE_PREFIX,
          connection: {
            url: process.env.REDIS_URL ?? 'redis://127.0.0.1:56379',
            maxRetriesPerRequest: 1,
            enableOfflineQueue: false,
          },
        });
        created.on('error', () => {});
        try {
          await created.waitUntilReady();
        } catch (error) {
          await created.close().catch(() => {});
          throw error;
        }
        queue = created;
      }
      await queue.add('allocate', { importId }, {
        jobId: importId,
        attempts: 3,
        backoff: { type: 'exponential', delay: 1000 },
      });
    },
    async close() {
      await queue?.close();
    },
  };
}

interface RateLimitRedis {
  incrby(key: string, value: number): Promise<number>;
  expire(key: string, seconds: number): Promise<number>;
}

export function createEventRateLimiter(redisUrl = process.env.REDIS_URL ?? 'redis://127.0.0.1:56379') {
  let connection: RedisConnection | undefined;
  let wired = false;

  async function client(): Promise<RateLimitRedis> {
    if (!connection) {
      connection = new RedisConnection({
        url: redisUrl,
        maxRetriesPerRequest: 1,
        connectTimeout: 2_000,
        commandTimeout: 2_000,
        lazyConnect: true,
        retryStrategy: () => null,
      });
      connection.on('error', () => {});
    }
    const redis = await connection.client;
    if (!wired) {
      wired = true;
      redis.on('error', () => {});
    }
    return redis as unknown as RateLimitRedis;
  }

  return {
    async consume(key: string, amount: number, limit: number, windowSeconds = 60): Promise<boolean> {
      const redis = await client();
      const count = await redis.incrby(key, amount);
      if (count === amount) await redis.expire(key, windowSeconds);
      return count <= limit;
    },
    async close() {
      const current = connection;
      connection = undefined;
      if (current) await current.close().catch(() => {});
    },
  };
}
