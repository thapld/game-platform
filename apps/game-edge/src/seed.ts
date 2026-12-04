import { CreateBucketCommand, HeadBucketCommand, PutObjectCommand, S3ServiceException } from '@aws-sdk/client-s3';
import { validateHostingConfig } from '@gp/hosting';
import { readFile } from 'node:fs/promises';
import { devConfig } from './config.js';
import { s3Client } from './s3.js';

const config = devConfig();
validateHostingConfig(config);
const client = s3Client(config);
const Bucket = config.bucket;
const prefix = 'games/sample/demo/';
const files = ['index.html', 'game.js', 'style.css'] as const;

try {
  try {
    await client.send(new HeadBucketCommand({ Bucket }));
  } catch (error) {
    if (!(error instanceof S3ServiceException) || error.$metadata.httpStatusCode !== 404) throw error;
    await client.send(new CreateBucketCommand({ Bucket }));
  }

  for (const file of files) {
    const input = await readFile(new URL(import.meta.resolve(`@gp/sample-game/${file}`)), 'utf8');
    const sdkAttribute = config.sdkUrl.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
    const Body = file === 'index.html' ? input.replace('@@SDK_URL@@', sdkAttribute) : input;
    await client.send(new PutObjectCommand({ Bucket, Key: prefix + file, Body }));
  }
  await client.send(new PutObjectCommand({
    Bucket,
    Key: prefix + '__manifest.json',
    Body: JSON.stringify({ files, backendOrigins: [] }),
    ContentType: 'application/json',
  }));
  console.log(`Seeded ${Bucket}/${prefix}`);
} finally {
  client.destroy();
}
