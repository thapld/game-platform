import { expect, test } from '@playwright/test';
import { connectDatabase } from '@gp/db';
import { events } from '@gp/db/events';
import { and, eq, gte, inArray } from 'drizzle-orm';
import { catalogEnv } from '../game-edge-env.js';

test('a guest finds a game, finishes the preroll, and starts playing', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  const since = new Date();
  await page.goto('/');
  await page.getByRole('searchbox', { name: 'Search games' }).fill('neonn drift');
  await page.getByRole('searchbox', { name: 'Search games' }).press('Enter');
  await expect(page.getByRole('heading', { name: /Search results/ })).toBeVisible();
  await page.getByRole('main').getByRole('link', { name: /Neon Drift 2099/ }).click();
  const sessionStart = page.waitForResponse((res) =>
    res.url().includes('/api/player/sessions/start') && res.request().method() === 'POST');
  const adImpressionReq = page.waitForRequest((req) =>
    req.url().endsWith('/api/events') && req.method() === 'POST' && Boolean(req.postData()?.includes('"adImpression"')));
  await page.getByRole('button', { name: 'Start playing' }).click();
  const ad = page.getByRole('dialog', { name: 'Advertisement' });
  await expect(ad).toBeVisible();
  await ad.getByRole('button', { name: 'Continue to game' }).click();
  const [sessionRes, impression] = await Promise.all([sessionStart, adImpressionReq]);
  expect(sessionRes.status()).toBe(201);
  const { sessionId } = await sessionRes.json() as { sessionId: string };
  expect(sessionId).toBeTruthy();
  expect(JSON.parse(impression.postData() ?? '{}')).toMatchObject({ gameId: 'sample', eventType: 'adImpression', sessionId });
  const game = page.frameLocator('iframe[title="Neon Drift 2099"]');
  await expect(game.getByRole('status', { name: 'SDK status' })).toHaveText('Connected to portal');
  await game.getByRole('button', { name: 'Start game' }).click();
  await expect(page.getByTestId('player')).toHaveAttribute('data-game-state', 'playing');
  expect(errors).toEqual([]);

  const { db, close } = connectDatabase(catalogEnv.DATABASE_URL);
  try {
    await expect.poll(async () => {
      const rows = await db
        .select({ eventType: events.eventType })
        .from(events)
        .where(and(
          eq(events.gameId, 'sample'),
          eq(events.sessionId, sessionId),
          gte(events.occurredAt, since),
          inArray(events.eventType, ['adImpression', 'loadingStop', 'gameplayStart']),
        ));
      return new Set(rows.map((r) => r.eventType)).size;
    }, { timeout: 10_000 }).toBe(3);
  } finally {
    await close();
  }
});

test('the localized game exposes its canonical link, structured data, and sitemap entry', async ({ page, request }) => {
  await page.goto('/vi/game/neon-drift-2099');
  await expect(page.locator('link[rel=canonical]')).toHaveAttribute('href', 'http://localhost:3100/vi/game/neon-drift-2099');
  const schema = await page.locator('script[type="application/ld+json"]').textContent();
  expect(JSON.parse(schema ?? '{}')).toMatchObject({ '@type': 'VideoGame', inLanguage: 'vi' });
  const response = await request.get('/sitemap.xml');
  expect(response.ok()).toBe(true);
  expect(await response.text()).toContain('http://localhost:3100/vi/game/neon-drift-2099');
});

test('random play routes to a playable catalog game', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('link', { name: 'Random game' }).click();
  await expect(page).toHaveURL(/\/game\/neon-drift-2099$/);
  await expect(page.getByRole('button', { name: 'Start playing' })).toBeVisible();
});

test('the game page records the SDK launch time and uncaught game errors', async ({ page }) => {
  const since = new Date();
  await page.goto('/game/neon-drift-2099');
  const sessionStart = page.waitForResponse((res) =>
    res.url().includes('/api/player/sessions/start') && res.request().method() === 'POST');
  const launchReq = page.waitForRequest((req) =>
    req.url().endsWith('/api/events') && req.method() === 'POST' && Boolean(req.postData()?.includes('"launch"')));
  await page.getByRole('button', { name: 'Start playing' }).click();
  await page.getByRole('dialog', { name: 'Advertisement' }).getByRole('button', { name: 'Continue to game' }).click();
  const { sessionId } = await (await sessionStart).json() as { sessionId: string };
  const launch = JSON.parse((await launchReq).postData() ?? '{}') as { metadata?: { ms?: unknown } };
  expect(launch).toMatchObject({ gameId: 'sample', eventType: 'launch', sessionId });
  expect(Number.isInteger(launch.metadata?.ms) && (launch.metadata?.ms as number) >= 0).toBe(true);

  const game = page.frameLocator('iframe[title="Neon Drift 2099"]');
  await expect(game.getByRole('status', { name: 'SDK status' })).toHaveText('Connected to portal');
  const message = `e2e uncaught ${since.getTime()}`;
  const errorReq = page.waitForRequest((req) =>
    req.url().endsWith('/api/events') && req.method() === 'POST' && Boolean(req.postData()?.includes(message)));
  const gameFrame = page.frames().find((frame) => frame.url().startsWith(catalogEnv.GAME_ORIGIN_PATTERN.replace('{gameId}', 'sample')));
  expect(gameFrame).toBeDefined();
  await gameFrame!.evaluate((text) => { setTimeout(() => { throw new Error(text); }); }, message);
  expect(JSON.parse((await errorReq).postData() ?? '{}')).toMatchObject({
    gameId: 'sample', eventType: 'error', sessionId, metadata: { kind: 'error', message: expect.stringContaining(message) },
  });

  const { db, close } = connectDatabase(catalogEnv.DATABASE_URL);
  try {
    await expect.poll(async () => {
      const rows = await db
        .select({ eventType: events.eventType, metadata: events.metadata })
        .from(events)
        .where(and(
          eq(events.gameId, 'sample'),
          eq(events.sessionId, sessionId),
          gte(events.occurredAt, since),
          inArray(events.eventType, ['launch', 'error']),
        ));
      return rows.map((row) => row.eventType).sort();
    }, { timeout: 10_000 }).toEqual(['error', 'launch']);
  } finally {
    await close();
  }
});

test('public SDK docs render v1 signatures in both locales, link from Studio, and handle copy states', async ({ page }) => {
  await page.addInitScript(() => {
    (window as unknown as { __copied?: string; __clipFail?: boolean }).__clipFail = false;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          const state = window as unknown as { __copied?: string; __clipFail?: boolean };
          if (state.__clipFail) throw new Error('Clipboard denied');
          state.__copied = text;
        },
      },
    });
  });

  await page.goto('/docs/sdk');
  await expect(page.getByRole('heading', { name: 'GPSDK v1 Integration Documentation' })).toBeVisible();
  await expect(page.locator('#quickstart')).toContainText('https://play.demover.site/sdk/v1.js');
  await expect(page.locator('#quickstart')).toContainText('window.GPSDK.init()');
  await expect(page.locator('#lifecycle')).toContainText('gameplayStart()');
  await expect(page.locator('#ads-api')).toContainText("ad.requestAd('rewarded'");
  await expect(page.locator('#ads-api')).toContainText("'adsDisabled'");
  await expect(page.locator('#leaderboard-api')).toContainText("leaderboard.submitScore('high', 14850)");

  await page.getByRole('link', { name: 'Ads API' }).click();
  await expect(page).toHaveURL(/#ads-api$/);

  const firstCopy = page.getByRole('button', { name: 'Copy' }).first();
  await firstCopy.click();
  await expect(page.getByRole('button', { name: 'Copied' }).first()).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { __copied?: string }).__copied))
    .toContain('https://play.demover.site/sdk/v1.js');

  await page.evaluate(() => {
    (window as unknown as { __clipFail?: boolean }).__clipFail = true;
  });
  await page.getByRole('button', { name: 'Copy' }).first().click();
  await expect(page.getByRole('button', { name: 'Copy failed' }).first()).toBeVisible();

  await page.goto('/vi/docs/sdk');
  await expect(page.getByRole('heading', { name: 'Tài liệu tích hợp GPSDK v1' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sao chép' }).first()).toBeVisible();
  await expect(page.locator('header').getByRole('link', { name: 'GPSDK v1' })).toHaveAttribute('href', '/vi/studio');
});
