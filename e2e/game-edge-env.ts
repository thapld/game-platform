import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

const defaults = parseEnv(readFileSync(new URL('../.env.example', import.meta.url), 'utf8'));
if (!defaults.DATABASE_URL) throw new Error('Missing development DATABASE_URL in .env.example');
const database = new URL(defaults.DATABASE_URL);
database.pathname = '/game_platform_e2e';

export const portalOrigin = 'http://localhost:3100';
export const gameEdgeEnv = {
  PORTAL_ORIGIN: portalOrigin,
  GAME_ORIGIN_PATTERN: 'http://g-{gameId}.games.localhost:8877',
  SDK_URL: 'http://g-sample.games.localhost:8877/sdk.js',
  S3_BUCKET: 'game-builds-e2e',
  SDK_E2E_BUILD: '1',
};

export const catalogEnv = {
  ...gameEdgeEnv,
  API_ORIGIN: 'http://127.0.0.1:4100',
  DATABASE_URL: process.env.CATALOG_E2E_DATABASE_URL ?? database.href,
  CATALOG_AD_PROVIDER: 'mock',
  GP_SEED_FIXTURES: 'true',
  ENABLE_DEV_PLAYER: 'true',
  BUILD_QUEUE_PREFIX: 'gp-e2e-builds',
  REDIS_URL: process.env.BUILD_TEST_REDIS_URL ?? defaults.REDIS_URL ?? 'redis://127.0.0.1:56379',
  SMTP_HOST: process.env.MAILPIT_SMTP_HOST ?? '127.0.0.1',
  SMTP_PORT: process.env.MAILPIT_SMTP_PORT ?? '1025',
  SMTP_SECURE: 'false',
  SMTP_REQUIRE_TLS: 'false',
  SMTP_USER: '',
  SMTP_PASSWORD: '',
  GOOGLE_CLIENT_ID: '',
};
