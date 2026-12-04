import { expect, test } from '@playwright/test';
import { gameEdgeEnv, portalOrigin } from '../game-edge-env.js';

for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
  test(`sample game plays after the mock preroll and reports SDK events at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });
    await page.goto('/dev/player');
    await page.getByRole('button', { name: 'Play sample game' }).click();
    const ad = page.getByRole('dialog', { name: 'Mock preroll' });
    await expect(ad).toBeVisible();
    await ad.getByRole('button', { name: 'Finish mock ad' }).click();

    const frame = page.frameLocator('iframe[title="Sample game"]');
    await expect(frame.getByRole('status', { name: 'SDK status' })).toHaveText('Connected to portal');
    await expect(page.getByRole('list', { name: 'SDK events' })).toContainText('loadingStop');
    await frame.getByRole('button', { name: 'Start game' }).click();
    await expect(page.getByRole('list', { name: 'SDK events' })).toContainText('gameplayStart');
    await frame.getByRole('button', { name: 'Request rewarded ad' }).click();
    const rewarded = page.getByRole('dialog', { name: 'Mock rewarded ad' });
    await expect(rewarded).toBeVisible();
    await rewarded.getByRole('button', { name: 'Finish mock ad' }).click();
    await expect(frame.getByRole('status', { name: 'SDK status' })).toHaveText('Reward earned');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport.width);
    expect(errors).toEqual([]);
  });
}

test('an independent sample frame stays in local mode while the player connects', async ({ page }) => {
  await page.goto('/dev/player');
  const gameUrl = gameEdgeEnv.SDK_URL.replace('/sdk.js', '/demo/');
  let releaseMainFrame!: () => void;
  const mainFrameMayLoad = new Promise<void>((resolve) => { releaseMainFrame = resolve; });
  await page.route(gameUrl, async (route) => {
    await mainFrameMayLoad;
    await route.continue();
  });

  await page.getByRole('button', { name: 'Play sample game' }).click();
  await page.getByRole('button', { name: 'Finish mock ad' }).click();
  try {
    await page.evaluate((url) => {
      const sibling = document.createElement('iframe');
      sibling.title = 'Independent sample';
      sibling.src = url + '?independent=1';
      document.body.append(sibling);
    }, gameUrl);
    const independent = page.frameLocator('iframe[title="Independent sample"]');
    await expect(independent.getByRole('status', { name: 'SDK status' })).toHaveText('Connected in local mode');
    await expect(page.getByRole('list', { name: 'SDK events' })).toBeEmpty();
  } finally {
    releaseMainFrame();
  }
  const sample = page.frameLocator('iframe[title="Sample game"]');
  await expect(sample.getByRole('status', { name: 'SDK status' })).toHaveText('Connected to portal');
  await expect(page.getByRole('list', { name: 'SDK events' })).toContainText('init');
});

test('the sample game loads from its g- prefixed game origin', async ({ page }) => {
  const origin = 'http://g-sample.games.localhost:8877';
  expect(gameEdgeEnv.GAME_ORIGIN_PATTERN.replace('{gameId}', 'sample')).toBe(origin);
  await page.goto('/dev/player');
  await page.getByRole('button', { name: 'Play sample game' }).click();
  await page.getByRole('button', { name: 'Finish mock ad' }).click();
  await expect(page.locator('iframe[title="Sample game"]')).toHaveAttribute('src', `${origin}/demo/`);
  await expect(page.frameLocator('iframe[title="Sample game"]').getByRole('status', { name: 'SDK status' }))
    .toHaveText('Connected to portal');
});

test('the portal serves the browser SDK at /sdk/v1.js', async ({ request }) => {
  const response = await request.get('/sdk/v1.js');
  expect(response.status()).toBe(200);
  expect(response.headers()['content-type']).toMatch(/^(?:application|text)\/javascript\b/);
  expect(response.headers()['cache-control']).toBe('public, max-age=300, must-revalidate');
  expect(response.headers()['x-content-type-options']).toBe('nosniff');
  // The portal build embeds its own origin as the only parent the SDK will talk to.
  expect(await response.text()).toContain(JSON.stringify(portalOrigin));
});
