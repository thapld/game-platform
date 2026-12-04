import { existsSync } from 'node:fs';
import { defineConfig } from 'drizzle-kit';
import { databaseUrl } from './src/index.js';

const envFile = new URL('../../.env', import.meta.url);
if (existsSync(envFile)) process.loadEnvFile(envFile);

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/schema/*.ts',
  out: './migrations',
  dbCredentials: { url: databaseUrl() },
});
