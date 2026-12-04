import { GetObjectCommand, HeadObjectCommand, S3Client, S3ServiceException } from '@aws-sdk/client-s3';
import type { GameStore } from '@gp/hosting';
import type { EdgeConfig } from './config.js';

export function s3Client(config: Pick<EdgeConfig, 'endpoint' | 'accessKeyId' | 'secretAccessKey'>) {
  return new S3Client({
    endpoint: config.endpoint,
    forcePathStyle: true,
    region: 'us-east-1',
    credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
  });
}

export function s3GameStore(client: S3Client, Bucket: string): GameStore {
  async function object(Key: string, head: boolean) {
    try {
      return head
        ? await client.send(new HeadObjectCommand({ Bucket, Key }))
        : await client.send(new GetObjectCommand({ Bucket, Key }));
    } catch (error) {
      if (error instanceof S3ServiceException && error.$metadata.httpStatusCode === 404) return null;
      throw error;
    }
  }

  return {
    async manifest(key) {
      const result = await object(key, false);
      if (!result || !('Body' in result) || !result.Body) return null;
      const json = await result.Body.transformToString();
      try {
        return JSON.parse(json) as unknown;
      } catch {
        return null;
      }
    },
    async asset(key, head) {
      const result = await object(key, head);
      if (!result) return null;
      return {
        body: 'Body' in result && result.Body ? result.Body.transformToWebStream() : null,
        size: result.ContentLength,
      };
    },
  };
}
