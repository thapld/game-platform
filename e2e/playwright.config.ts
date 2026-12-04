import { defineConfig } from '@playwright/test';

import { catalogEnv, portalOrigin } from './game-edge-env.js';

export default defineConfig({
  testDir: './tests',
  globalSetup: './support/wave-setup.ts',
  forbidOnly: Boolean(process.env.CI),
  use: { baseURL: portalOrigin, trace: 'retain-on-failure' },
  projects: [
    { name: 'smoke-readonly', testMatch: ['home.spec.ts', 'player.spec.ts', 'catalog.spec.ts', 'auth.spec.ts'] },
    { name: 'smoke-wave-a', testMatch: ['wave-a.spec.ts'], dependencies: ['smoke-readonly'] },
    { name: 'smoke', testMatch: ['wave-b.spec.ts'], dependencies: ['smoke-wave-a'] },
    { name: 'visual', testMatch: 'visual.spec.ts' },
  ],
  webServer: [
    {
      command: 'pnpm --filter @gp/api exec tsx src/catalog/prepare-e2e.ts && pnpm -w db:migrate && pnpm --filter @gp/api seed:catalog && pnpm --filter @gp/api start',
      url: `${catalogEnv.API_ORIGIN}/health`,
      timeout: 120_000,
      env: catalogEnv,
    },
    {
      command: 'pnpm --filter @gp/web build && pnpm --filter @gp/web start --hostname localhost --port 3100',
      url: portalOrigin,
      timeout: 180_000,
      env: catalogEnv,
    },
    {
      command: 'pnpm --filter @gp/sdk build && pnpm --filter @gp/game-edge seed && pnpm --filter @gp/game-edge dev',
      url: 'http://127.0.0.1:8877/health',
      timeout: 120_000,
      env: catalogEnv,
    },
    {
      command: 'pnpm --filter @gp/worker start',
      wait: { stdout: /Build worker ready/ },
      timeout: 120_000,
      env: catalogEnv,
    },
  ],
});
