import { HeadObjectCommand, PutObjectCommand, S3Client, S3ServiceException } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Queue } from 'bullmq';

const type = 'application/zip';
const headers = { 'Content-Type': type, 'If-None-Match': '*' };
const expiry = 900;

export function buildLimit() {
  const mb = Number(process.env.MAX_BUILD_MB ?? 30);
  if (!Number.isSafeInteger(mb) || mb < 1 || mb > 200) throw new Error('MAX_BUILD_MB must be an integer from 1 to 200');
  return mb * 1024 * 1024;
}

export function studioUploads() {
  const Bucket = process.env.S3_BUCKET ?? 'game-builds';
  const s3 = new S3Client({
    region: 'us-east-1',
    endpoint: process.env.S3_ENDPOINT ?? 'http://127.0.0.1:9000',
    forcePathStyle: true,
    credentials: {
      accessKeyId: process.env.S3_ACCESS_KEY_ID ?? 'gp_local',
      secretAccessKey: process.env.S3_SECRET_ACCESS_KEY ?? 'gp_local_dev',
    },
    requestChecksumCalculation: 'WHEN_REQUIRED',
  });
  let queue: Queue<{ buildId: string }> | undefined;
  const key = (id: string) => `uploads/${id}`;
  return {
    async presign(id: string, size: number) {
      const uploadUrl = await getSignedUrl(s3, new PutObjectCommand({
        Bucket, Key: key(id), ContentType: type, ContentLength: size, IfNoneMatch: '*',
      }), { expiresIn: expiry, signableHeaders: new Set(['content-type', 'content-length', 'if-none-match']) });
      return { uploadUrl, uploadHeaders: headers, expiresIn: expiry };
    },
    async matches(id: string, size: number) {
      try {
        const object = await s3.send(new HeadObjectCommand({ Bucket, Key: key(id) }));
        const contentType = object.ContentType?.split(';')[0]?.trim().toLowerCase();
        return object.ContentLength === size && contentType === type;
      } catch (error) {
        if (error instanceof S3ServiceException && error.$metadata.httpStatusCode === 404) return false;
        throw error;
      }
    },
    async enqueue(id: string) {
      if (!queue) {
        const created = new Queue<{ buildId: string }>('game-builds', {
          prefix: process.env.BUILD_QUEUE_PREFIX,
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
      await queue.add('check', { buildId: id }, { jobId: id, attempts: 3, backoff: { type: 'exponential', delay: 1000 } });
    },
    async close() {
      s3.destroy();
      await queue?.close();
    },
  };
}
