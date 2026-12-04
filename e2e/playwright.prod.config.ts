import { defineConfig } from '@playwright/test';

const origin = process.env.GP_SMOKE_ORIGIN;
if (!origin) throw new Error('Run this suite with pnpm prod:smoke');

export default defineConfig({
  testDir: './tests',
  outputDir: './playwright-report/production-results',
  testMatch: process.env.GP_SMOKE_PERF === '1' ? 'perf.spec.ts' : 'production.spec.ts',
  workers: 1,
  use: {
    baseURL: origin,
    ignoreHTTPSErrors: true,
    trace: 'retain-on-failure',
    launchOptions: {
      args: ['--host-resolver-rules=MAP play.local.test 127.0.0.1, MAP *.games.local.test 127.0.0.1', '--no-proxy-server'],
    },
  },
});
