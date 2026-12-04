import { DeleteObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { storageConfig } from '@gp/hosting';
import { Queue } from 'bullmq';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const type = 'application/zip';
// Local file header, or the end-of-central-directory record of an empty archive.
const zipSignatures = [Buffer.from('PK\x03\x04', 'latin1'), Buffer.from('PK\x05\x06', 'latin1')];
const partSize = 5 * 1024 * 1024;

export class UploadRejected extends Error {
  constructor(message: string, readonly statusCode: number) {
    super(message);
  }
}

export function buildLimit() {
  const mb = Number(process.env.MAX_BUILD_MB ?? 30);
  if (!Number.isSafeInteger(mb) || mb < 1 || mb > 200) throw new Error('MAX_BUILD_MB must be an integer from 1 to 200');
  return mb * 1024 * 1024;
}

/** Counts bytes and checks the ZIP signature while the archive streams through. */
function zipGuard(limit: number) {
  let size = 0;
  let head = Buffer.alloc(0);
  const verify = () => {
    if (!zipSignatures.some((signature) => head.subarray(0, 4).equals(signature))) {
      return new UploadRejected('Build must be a ZIP archive', 415);
    }
  };
  const stream = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      size += chunk.length;
      if (size > limit) return callback(new UploadRejected('Build exceeds the upload size limit', 413));
      if (head.length < 4) {
        head = Buffer.concat([head, chunk.subarray(0, 4 - head.length)]);
        if (head.length === 4) {
          const error = verify();
          if (error) return callback(error);
        }
      }
      callback(null, chunk);
    },
    flush(callback) {
      callback(head.length < 4 ? new UploadRejected('Build must be a ZIP archive', 415) : null);
    },
  });
  return { stream, size: () => size };
}

export function studioUploads(env = process.env) {
  const { bucket: Bucket, client } = storageConfig(env);
  const s3 = new S3Client({ ...client, requestChecksumCalculation: 'WHEN_REQUIRED' });
  let queue: Queue<{ buildId: string }> | undefined;
  const key = (id: string) => `uploads/${id}`;
  const remove = (id: string) => s3.send(new DeleteObjectCommand({ Bucket, Key: key(id) }));
  return {
    /**
     * Streams an archive to `uploads/<id>` without buffering more than one part.
     * Any failure (size, signature, client abort, storage) aborts the multipart
     * upload and deletes the key, so no partial object survives.
     */
    async store(id: string, source: Readable, limit: number) {
      const guard = zipGuard(limit);
      const upload = new Upload({
        client: s3,
        queueSize: 1,
        partSize,
        params: { Bucket, Key: key(id), Body: guard.stream, ContentType: type, IfNoneMatch: '*' },
      });
      const done = upload.done();
      const piping = pipeline(source, guard.stream);
      try {
        await Promise.all([piping, done]);
      } catch (error) {
        // Fail the body with an error (never a clean end) so the uploader cannot
        // complete a truncated object, then wait for it to abort the multipart upload.
        const reason = error instanceof Error ? error : new Error('Upload failed');
        guard.stream.destroy(reason);
        source.destroy(reason);
        await Promise.allSettled([piping, done]);
        await remove(id).catch(() => {});
        throw error;
      }
      return guard.size();
    },
    remove,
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
