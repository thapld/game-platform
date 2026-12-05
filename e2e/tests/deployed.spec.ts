import { expect, test } from '@playwright/test';

function gameOriginFor(gameId: string): URL {
  const pattern = process.env.GAME_ORIGIN_PATTERN ?? 'https://g-{gameId}.demotevi.space';
  return new URL(pattern.replace('{gameId}', gameId));
}

test('the deployed portal serves health, JWKS, SDK, SSR routes, and game-edge health without demo fixtures', async ({ page, request, baseURL }) => {
  const health = await request.get('/api/health', { headers: { 'Cache-Control': 'no-cache' } });
  expect(health.ok()).toBe(true);
  expect(await health.json()).toMatchObject({ status: 'ok' });

  const jwks = await request.get('/.well-known/jwks.json');
  expect(jwks.ok()).toBe(true);
  expect((await jwks.json() as { keys: Array<{ kty: string }> }).keys[0]?.kty).toBe('RSA');

  const sdk = await request.get('/sdk/v1.js');
  expect(sdk.ok()).toBe(true);
  expect(sdk.headers()['content-type']).toContain('javascript');
  expect((await sdk.text()).length).toBeGreaterThan(0);

  const gameOrigin = gameOriginFor('health');
  expect(gameOrigin.origin).not.toBe(baseURL);
  expect(gameOrigin.protocol).toBe('https:');

  const gameHealth = await request.get(`${gameOrigin.origin}/health`);
  expect(gameHealth.status()).toBe(200);
  expect((await gameHealth.text()).trim()).toBe('ok');

  const missingAsset = await request.get(`${gameOrigin.origin}/nonexistent/index.html`);
  expect(missingAsset.status()).toBe(404);

  for (const route of ['/', '/browse', '/docs/sdk', '/login']) {
    const response = await page.goto(route);
    expect(response?.status(), route).toBe(200);
    await expect(page.getByRole('heading').first(), route).toBeVisible();
  }
});
