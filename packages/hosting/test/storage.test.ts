import { expect, test } from 'vitest';
import { storageConfig, storageDefaults } from '../src/index.js';

test('storage config falls back to the local RustFS defaults', () => {
  expect(storageConfig({})).toEqual({
    bucket: storageDefaults.bucket,
    client: {
      endpoint: 'http://127.0.0.1:9000',
      region: 'us-east-1',
      forcePathStyle: true,
      credentials: { accessKeyId: 'gp_local', secretAccessKey: 'gp_local_dev' },
    },
  });
  // Blank values (e.g. an unset compose interpolation) count as unset.
  expect(storageConfig({ S3_ENDPOINT: ' ', S3_BUCKET: '' })).toEqual(storageConfig({}));
});

test('storage config reads every S3_* variable', () => {
  expect(storageConfig({
    S3_ENDPOINT: 'http://rustfs:9000',
    S3_REGION: 'eu-central-1',
    S3_BUCKET: 'game-builds-t2',
    S3_ACCESS_KEY_ID: 'access',
    S3_SECRET_ACCESS_KEY: 'secret',
    S3_FORCE_PATH_STYLE: 'false',
  })).toEqual({
    bucket: 'game-builds-t2',
    client: {
      endpoint: 'http://rustfs:9000',
      region: 'eu-central-1',
      forcePathStyle: false,
      credentials: { accessKeyId: 'access', secretAccessKey: 'secret' },
    },
  });
  expect(storageConfig({ S3_FORCE_PATH_STYLE: '1' }).client.forcePathStyle).toBe(true);
  expect(storageConfig({ S3_FORCE_PATH_STYLE: 'FALSE' }).client.forcePathStyle).toBe(false);
});

test.each([
  [{ S3_ENDPOINT: 'rustfs:9000' }, /S3_ENDPOINT/],
  [{ S3_ENDPOINT: 'ftp://rustfs:9000' }, /S3_ENDPOINT/],
  [{ S3_ENDPOINT: 'http://user:pass@rustfs:9000' }, /S3_ENDPOINT/],
  [{ S3_BUCKET: 'Game_Builds' }, /S3_BUCKET/],
  [{ S3_BUCKET: 'ab' }, /S3_BUCKET/],
  [{ S3_FORCE_PATH_STYLE: 'yes' }, /S3_FORCE_PATH_STYLE/],
])('storage config rejects invalid settings %#', (env, message) => {
  expect(() => storageConfig(env)).toThrow(message);
});
