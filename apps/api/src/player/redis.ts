import { RedisConnection } from 'bullmq';

export const PLAYING_NOW_TTL_SECONDS = 90;
const PLAYING_NOW_TTL_MS = PLAYING_NOW_TTL_SECONDS * 1_000;

export function playingNowKey(gameId: string, prefix = process.env.PLAYER_REDIS_PREFIX ?? 'gp'): string {
  return `${prefix}:playing:${gameId}`;
}

export function createPlayingNowStore(redisUrl = process.env.REDIS_URL ?? 'redis://127.0.0.1:56379') {
  let connection: RedisConnection | undefined;
  let commandsRegistered = false;

  async function client() {
    if (!connection) {
      const created = new RedisConnection({
        url: redisUrl,
        maxRetriesPerRequest: null,
        enableOfflineQueue: false,
      });
      created.on('error', () => {});
      try {
        await created.client;
      } catch (error) {
        await created.close().catch(() => {});
        throw error;
      }
      connection = created;
      commandsRegistered = false;
    }
    const redis = await connection.client;
    if (!commandsRegistered) {
      redis.defineCommand('gpPlayingTouch', {
        numberOfKeys: 1,
        lua: [
          "redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', ARGV[1])",
          "redis.call('ZADD', KEYS[1], ARGV[2], ARGV[3])",
          "redis.call('EXPIRE', KEYS[1], ARGV[4])",
          "return redis.call('ZCARD', KEYS[1])",
        ].join('; '),
      });
      redis.defineCommand('gpPlayingLeave', {
        numberOfKeys: 1,
        lua: [
          "redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', ARGV[1])",
          "redis.call('ZREM', KEYS[1], ARGV[2])",
          "return redis.call('ZCARD', KEYS[1])",
        ].join('; '),
      });
      redis.defineCommand('gpPlayingCount', {
        numberOfKeys: 1,
        lua: [
          "redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', ARGV[1])",
          "return redis.call('ZCARD', KEYS[1])",
        ].join('; '),
      });
      commandsRegistered = true;
    }
    return redis;
  }

  return {
    async touch(gameId: string, sessionId: string, nowMs = Date.now()): Promise<number> {
      const redis = await client();
      const count = await redis.runCommand('gpPlayingTouch', [
        playingNowKey(gameId),
        String(nowMs),
        String(nowMs + PLAYING_NOW_TTL_MS),
        sessionId,
        String(PLAYING_NOW_TTL_SECONDS),
      ]);
      return Number(count);
    },

    async leave(gameId: string, sessionId: string, nowMs = Date.now()): Promise<number> {
      const redis = await client();
      const count = await redis.runCommand('gpPlayingLeave', [
        playingNowKey(gameId),
        String(nowMs),
        sessionId,
      ]);
      return Number(count);
    },

    async count(gameId: string, nowMs = Date.now()): Promise<number> {
      const redis = await client();
      const count = await redis.runCommand('gpPlayingCount', [
        playingNowKey(gameId),
        String(nowMs),
      ]);
      return Number(count);
    },

    async close() {
      const current = connection;
      connection = undefined;
      commandsRegistered = false;
      if (current) await current.close();
    },
  };
}
