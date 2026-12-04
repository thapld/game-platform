import { hostname } from 'node:os';

export const workerHeartbeatKey = (prefix = process.env.BUILD_QUEUE_PREFIX ?? 'bull') => `${prefix}:worker:health:${hostname()}`;
export const workerHeartbeatTtl = 30;
