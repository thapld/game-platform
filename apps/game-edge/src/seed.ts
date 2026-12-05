import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * Refuses demo fixture seeding in production unless GP_SEED_FIXTURES=true is explicitly set,
 * and allows disabling fixture seeding in non-production with GP_SEED_FIXTURES=false.
 */
export function assertFixtureSeedAllowed(env: NodeJS.ProcessEnv = process.env): void {
  if (env.GP_SEED_FIXTURES === 'false') {
    throw new Error('Fixture seeding is disabled because GP_SEED_FIXTURES=false.');
  }
  if (env.NODE_ENV === 'production' && env.GP_SEED_FIXTURES !== 'true') {
    throw new Error(
      'Refusing to seed demo fixtures when NODE_ENV=production. Set GP_SEED_FIXTURES=true to override.',
    );
  }
}

const isMain = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  assertFixtureSeedAllowed(process.env);

  const [
    { PutObjectCommand },
    { readFile },
    { edgeConfig },
    { ensureBucket },
    { s3Client },
  ] = await Promise.all([
    import('@aws-sdk/client-s3'),
    import('node:fs/promises'),
    import('./config.js'),
    import('./ensure-bucket.js'),
    import('./s3.js'),
  ]);

  const config = edgeConfig();
  const client = s3Client(config);
  const Bucket = config.bucket;
  const prefix = 'games/sample/demo/';
  const files = ['index.html', 'game.js', 'style.css'] as const;

  try {
    await ensureBucket(client, Bucket);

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
}
