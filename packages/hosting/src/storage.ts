// One source for S3-compatible storage settings (RustFS in dev, CI and production; D17).
// The returned client options are structurally compatible with `S3ClientConfig` from
// `@aws-sdk/client-s3`, so this module stays free of the AWS SDK at runtime.

export type StorageEnv = Readonly<Record<string, string | undefined>>;

export interface StorageConfig {
  bucket: string;
  client: {
    endpoint: string;
    region: string;
    forcePathStyle: boolean;
    credentials: { accessKeyId: string; secretAccessKey: string };
  };
}

export const storageDefaults = {
  endpoint: 'http://127.0.0.1:9000',
  region: 'us-east-1',
  bucket: 'game-builds',
  accessKeyId: 'gp_local',
  secretAccessKey: 'gp_local_dev',
  forcePathStyle: true,
} as const;

function read(env: StorageEnv, name: string) {
  const value = env[name]?.trim();
  return value ? value : undefined;
}

function flag(env: StorageEnv, name: string, fallback: boolean) {
  const value = read(env, name)?.toLowerCase();
  if (value === undefined) return fallback;
  if (value === 'true' || value === '1') return true;
  if (value === 'false' || value === '0') return false;
  throw new Error(`${name} must be true or false`);
}

export function storageConfig(env: StorageEnv): StorageConfig {
  const endpoint = read(env, 'S3_ENDPOINT') ?? storageDefaults.endpoint;
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new Error('S3_ENDPOINT must be an http(s) URL');
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) {
    throw new Error('S3_ENDPOINT must be an http(s) URL without credentials');
  }
  const bucket = read(env, 'S3_BUCKET') ?? storageDefaults.bucket;
  // S3 bucket naming rules: 3-63 chars, lowercase letters, digits, dots and hyphens.
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)) throw new Error('S3_BUCKET is not a valid bucket name');
  return {
    bucket,
    client: {
      endpoint,
      region: read(env, 'S3_REGION') ?? storageDefaults.region,
      forcePathStyle: flag(env, 'S3_FORCE_PATH_STYLE', storageDefaults.forcePathStyle),
      credentials: {
        accessKeyId: read(env, 'S3_ACCESS_KEY_ID') ?? storageDefaults.accessKeyId,
        secretAccessKey: read(env, 'S3_SECRET_ACCESS_KEY') ?? storageDefaults.secretAccessKey,
      },
    },
  };
}
