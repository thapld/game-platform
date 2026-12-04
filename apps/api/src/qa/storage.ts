import { CopyObjectCommand, GetObjectCommand, PutObjectCommand, S3Client, S3ServiceException } from '@aws-sdk/client-s3';
import { Readable } from 'node:stream';
import { manifestSchema, resolveAsset } from '@gp/hosting';

export class InvalidBuildManifest extends Error {}

export function publicationStorage(env = process.env) {
  const Bucket = env.S3_BUCKET ?? 'game-builds';
  const client = new S3Client({
    endpoint: env.S3_ENDPOINT ?? 'http://127.0.0.1:9000',
    forcePathStyle: true,
    region: 'us-east-1',
    credentials: {
      accessKeyId: env.S3_ACCESS_KEY_ID ?? 'gp_local',
      secretAccessKey: env.S3_SECRET_ACCESS_KEY ?? 'gp_local_dev',
    },
    requestHandler: { connectionTimeout: 5_000, requestTimeout: 15_000, throwOnRequestTimeout: true },
  });

  async function publish(gameId: string, buildId: string) {
    const staged = `previews/${gameId}/${buildId}/`;
    const published = `games/${gameId}/${buildId}/`;
    const manifestKey = '__manifest.json';
    const response = await client.send(new GetObjectCommand({ Bucket, Key: staged + manifestKey }));
    if (!response.Body || response.ContentLength === undefined || response.ContentLength > 6 * 1024 * 1024) {
      if (response.Body instanceof Readable) response.Body.destroy();
      throw new InvalidBuildManifest();
    }

    const body = await response.Body.transformToString();
    let contents: unknown;
    try {
      contents = JSON.parse(body);
    } catch {
      throw new InvalidBuildManifest();
    }
    const manifest = manifestSchema.safeParse(contents).data;
    const checkPattern = 'https://{gameId}.example.test';
    const assetRoot = `https://${gameId}.example.test/${buildId}/`;
    if (!manifest || !manifest.files.includes('index.html') || new Set(manifest.files).size !== manifest.files.length) {
      throw new InvalidBuildManifest();
    }

    // Validate the whole list against the edge's path rules before copying any object.
    const objects = manifest.files.map((path) => {
      const encoded = path.split('/').map(encodeURIComponent).join('/');
      const asset = resolveAsset(new URL(assetRoot + encoded), checkPattern);
      if (asset?.path !== path || asset.gameId !== gameId || asset.buildId !== buildId) throw new InvalidBuildManifest();
      return { path, encoded };
    });

    // A previous attempt may have finished storage before its database commit.
    // Once the manifest exists, the published objects must stay immutable.
    try {
      const existing = await client.send(new GetObjectCommand({ Bucket, Key: published + manifestKey }));
      if (existing.ContentLength !== response.ContentLength || await existing.Body?.transformToString() !== body) {
        if (existing.Body instanceof Readable) existing.Body.destroy();
        throw new InvalidBuildManifest();
      }
      return;
    } catch (error) {
      if (!(error instanceof S3ServiceException) || error.$metadata.httpStatusCode !== 404) throw error;
    }

    // Staged builds are immutable. A failed copy can safely be replayed while the
    // edge has no manifest for the public prefix.
    const batchSize = 16;
    for (let offset = 0; offset < objects.length; offset += batchSize) {
      const results = await Promise.allSettled(objects.slice(offset, offset + batchSize).map(({ path, encoded }) =>
        client.send(new CopyObjectCommand({ Bucket, Key: published + path, CopySource: `${Bucket}/${staged}${encoded}` })),
      ));
      const failed = results.find((result) => result.status === 'rejected');
      if (failed) throw failed.reason;
    }
    await client.send(new PutObjectCommand({
      Bucket, Key: published + manifestKey, Body: body, ContentType: 'application/json', IfNoneMatch: '*',
    }));
  }

  return { publish, close: () => client.destroy() };
}
