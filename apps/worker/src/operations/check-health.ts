import { Queue } from 'bullmq';
import { workerHeartbeatKey } from './heartbeat.js';

const queue = new Queue('daily-stats', {
  connection: { url: process.env.REDIS_URL ?? 'redis://127.0.0.1:56379', maxRetriesPerRequest: 1 },
});
queue.on('error', () => { process.exitCode = 1; });
try {
  if (await (await queue.client).get(workerHeartbeatKey()) !== 'ready') process.exitCode = 1;
} finally {
  await queue.close();
}
