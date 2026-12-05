import { CreateBucketCommand, HeadBucketCommand, S3Client, S3ServiceException } from '@aws-sdk/client-s3';
import { storageConfig } from '@gp/hosting';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/** Ensures the target S3 bucket exists without writing any objects. */
export async function ensureBucket(client: Pick<S3Client, 'send'>, Bucket: string): Promise<void> {
  try {
    await client.send(new HeadBucketCommand({ Bucket }));
  } catch (error) {
    if (!(error instanceof S3ServiceException) || error.$metadata?.httpStatusCode !== 404) throw error;
    await client.send(new CreateBucketCommand({ Bucket }));
  }
}

const isMain = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  const { bucket, client: config } = storageConfig(process.env);
  const client = new S3Client(config);
  try {
    await ensureBucket(client, bucket);
    console.log(`Ensured bucket ${bucket}`);
  } finally {
    client.destroy();
  }
}
