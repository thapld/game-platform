import { defineConfig } from '@playwright/test';

const origin = process.env.E2E_BASE_URL;
if (!origin || new URL(origin).protocol !== 'https:') throw new Error('Set E2E_BASE_URL to the deployed HTTPS origin');

export default defineConfig({
  testDir: './tests',
  testMatch: 'deployed.spec.ts',
  outputDir: './playwright-report/deployed-results',
  use: { baseURL: origin, trace: 'retain-on-failure' },
});
