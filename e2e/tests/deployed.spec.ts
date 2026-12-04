import { expect, test } from '@playwright/test';

test('the deployed portal serves health, SDK and the sample on a separate game origin', async ({ page, request, baseURL }) => {
  const health = await request.get('/api/health', { headers: { 'Cache-Control': 'no-cache' } });
  expect(health.ok()).toBe(true);
  expect(await health.json()).toMatchObject({ status: 'ok' });
  const sdk = await request.get('/sdk/v1.js');
  expect(sdk.ok()).toBe(true);
  expect(sdk.headers()['content-type']).toContain('javascript');
  await page.goto('/');
  await expect(page.getByRole('heading').first()).toBeVisible();
  await page.goto('/game/neon-drift-2099');
  await page.getByRole('button', { name: 'Start playing' }).click();
  await expect(page.frameLocator('iframe').getByRole('status', { name: 'SDK status' }))
    .toHaveText('Connected to portal', { timeout: 15_000 });
  const game = new URL((await page.locator('iframe').getAttribute('src'))!);
  expect(game.origin).not.toBe(baseURL);
  expect(game.protocol).toBe('https:');
  expect(game.hostname).toBe('g-sample.demotevi.space');
});
