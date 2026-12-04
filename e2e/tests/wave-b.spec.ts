import { expect, test, type APIRequestContext } from '@playwright/test';
import { portalOrigin } from '../game-edge-env.js';
import { loginFixture, sampleArchive, waveFixtures } from '../support/wave.js';

async function post(request: APIRequestContext, path: string, data: Record<string, unknown>) {
  const reply = await request.post(path, { data, headers: { origin: portalOrigin } });
  expect(reply.ok(), `${path}: ${reply.status()} ${await reply.text()}`).toBe(true);
  return reply.json();
}

test('signed-in player unlocks achievements, persists cloud save, submits leaderboard score, and respects banner Risk 8', async ({ page, browser }) => {
  test.setTimeout(120_000);
  const fixture = waveFixtures();
  const studioContext = await browser.newContext({
    baseURL: portalOrigin,
    extraHTTPHeaders: { 'x-forwarded-for': '203.0.113.101' },
  });
  const qaContext = await browser.newContext({
    baseURL: portalOrigin,
    extraHTTPHeaders: { 'x-forwarded-for': '203.0.113.102' },
  });
  const studioPage = studioContext.newPage();
  const qaPage = qaContext.newPage();
  const [studioClient, qaClient] = await Promise.all([studioPage, qaPage]);
  const slug = `wave-b-${crypto.randomUUID().slice(0, 8)}`;
  const title = 'Wave B Arena';

  try {
    await loginFixture(studioClient.request, fixture.studio);
    await loginFixture(qaClient.request, fixture.qa);

    const { studios } = await (await studioClient.request.get('/api/studio')).json() as {
      studios: Array<{ id: string; status: string }>;
    };
    const studioId = studios.find((s) => s.status === 'approved')?.id;
    expect(studioId).toBeTruthy();

    const { game } = await post(studioClient.request, `/api/studio/${studioId}/games`, {
      slug,
      title: { en: title, vi: title },
      description: { en: 'Wave B integration verification game.', vi: 'Trò chơi kiểm thử Wave B.' },
      categoryId: 'action',
      coverUrl: '',
      controls: [],
      backendOrigins: [],
      achievements: [{ id: 'first-win', name: { en: 'First Win', vi: 'Chiến thắng đầu' }, xp: 150 }],
      leaderboards: [{ id: 'high', name: { en: 'High Score', vi: 'Điểm cao' }, min: 0, max: 10_000, sort: 'desc' }],
    });

    const zip = await sampleArchive();
    const uploaded = await studioClient.request.post(`/api/studio/games/${game.id}/builds`, {
      headers: { origin: portalOrigin },
      multipart: { version: '1.0.0', file: { name: 'build.zip', mimeType: 'application/zip', buffer: zip } },
    });
    expect(uploaded.status(), await uploaded.text()).toBe(201);
    const { build } = await uploaded.json() as { build: { id: string; status: string; size: number } };
    expect(build).toMatchObject({ status: 'uploaded', size: zip.length });
    await expect.poll(async () => (await qaClient.request.get(`/api/qa/builds/${build.id}/preview`)).status(), { timeout: 20_000 }).toBe(200);

    await qaClient.goto('/admin');
    await qaClient.getByRole('button', { name: new RegExp(title) }).click();
    await qaClient.getByRole('button', { name: 'Open preview' }).click();
    const preview = qaClient.frameLocator('iframe');
    await expect(preview.getByRole('status', { name: 'SDK status' })).toHaveText('Connected to portal');
    await preview.getByRole('button', { name: 'Start game' }).click();
    await expect(qaClient.getByRole('button', { name: 'Publish build' })).toBeEnabled();
    await qaClient.getByRole('button', { name: 'Publish build' }).click();
    await expect(qaClient.getByRole('status')).toContainText('Build published.');

    await expect.poll(async () => (await page.request.get(`/game/${slug}`)).status(), { timeout: 15_000 }).toBe(200);

    // (b) Register & verify email
    const email = `wave-b-${crypto.randomUUID()}@example.test`;
    const password = `local-${crypto.randomUUID()}`;
    await page.goto('/register');
    await page.getByLabel('Display name').fill('Wave B Player');
    await page.getByLabel('Email', { exact: true }).fill(email);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByRole('status')).toContainText('Check your email');

    const mailpit = process.env.MAILPIT_ORIGIN ?? 'http://127.0.0.1:8025';
    let messageId = '';
    await expect.poll(async () => {
      const result = await page.request.get(`${mailpit}/api/v1/search`, { params: { query: `to:${email}` } });
      if (!result.ok()) return '';
      messageId = (await result.json()).messages?.[0]?.ID ?? '';
      return messageId;
    }).not.toBe('');
    const message = await (await page.request.get(`${mailpit}/api/v1/message/${messageId}`)).json();
    const verifyUrl = String(message.Text).match(/https?:\/\/[^\s]+/)?.[0];
    expect(verifyUrl).toBeTruthy();
    await page.goto(verifyUrl!);

    await page.getByLabel('Email', { exact: true }).fill(email);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Sign in now' }).click();
    await expect(page.getByRole('heading', { name: 'Your account' })).toBeVisible();

    // Enter game
    await page.goto(`/game/${slug}`);
    await page.getByRole('button', { name: 'Start playing' }).click();
    await page.getByRole('button', { name: 'Continue to game' }).click();
    const gameFrame = page.frameLocator(`iframe[title="${title}"]`);
    await expect(gameFrame.getByRole('status', { name: 'SDK status' })).toHaveText('Connected to portal');

    // (b) Unlock achievement, (d) save cloud data, (e) submit leaderboard score, and test banner Risk 8
    const sdkOutcome = await gameFrame.locator('body').evaluate(async () => {
      const sdk = (window as Window & {
        GPSDK?: {
          game: { gameplayStart(): Promise<void>; gameplayStop(): Promise<void> };
          achievements: { unlock(id: string): Promise<{ unlocked: boolean; xpAwarded: number }> };
          data: { setItem(k: string, v: string): Promise<void>; getItem(k: string): Promise<string | null> };
          leaderboard: { submitScore(b: string, s: number): Promise<{ score: number }> };
          banner: { requestBanner(opts: { id: string; width: number; height: number }): Promise<void> };
        };
      }).GPSDK!;

      await sdk.game.gameplayStart();
      let blockedError = '';
      try {
        await sdk.banner.requestBanner({ id: 'top-ad', width: 320, height: 50 });
      } catch (err) {
        blockedError = err instanceof Error ? err.message : String(err);
      }
      await sdk.game.gameplayStop();
      await sdk.banner.requestBanner({ id: 'top-ad', width: 320, height: 50 });

      const ach = await sdk.achievements.unlock('first-win');
      await sdk.data.setItem('checkpoint', 'stage-3');
      const score = await sdk.leaderboard.submitScore('high', 420);
      return { blockedError, ach, score };
    });

    expect(sdkOutcome.blockedError).toMatch(/gameplay is stopped/);
    await expect(page.locator('[data-gp-banner-id="top-ad"]')).toBeVisible();
    expect(sdkOutcome.ach.unlocked).toBe(true);
    expect(sdkOutcome.ach.xpAwarded).toBe(150);
    expect(sdkOutcome.score.score).toBe(420);

    // (d) Verify cloud save via authoritative server API AND from a clean localStorage / fresh context
    const apiDataRes = await page.request.get(`/api/data/${encodeURIComponent(game.id)}/checkpoint`);
    expect(apiDataRes.ok()).toBe(true);
    expect(await apiDataRes.json()).toMatchObject({ key: 'checkpoint', value: 'stage-3' });

    const freshContext = await browser.newContext({
      baseURL: portalOrigin,
      storageState: await page.context().storageState(),
    });
    const freshPage = await freshContext.newPage();
    try {
      await freshPage.goto(`/game/${slug}`);
      await expect(freshPage.getByText('420')).toBeVisible();
      await freshPage.getByRole('button', { name: 'Start playing' }).click();
      await freshPage.getByRole('button', { name: 'Continue to game' }).click();
      const freshFrame = freshPage.frameLocator(`iframe[title="${title}"]`);
      await expect(freshFrame.getByRole('status', { name: 'SDK status' })).toHaveText('Connected to portal');
      const savedValue = await freshFrame.locator('body').evaluate(async () => {
        const sdk = (window as Window & {
          GPSDK?: { data: { getItem(k: string): Promise<string | null> } };
        }).GPSDK!;
        return sdk.data.getItem('checkpoint');
      });
      expect(savedValue).toBe('stage-3');
    } finally {
      await freshContext.close();
    }

    // (b) Profile shows XP and unlocked achievement
    await page.goto('/profile');
    await expect(page.getByText('First Win')).toBeVisible();
    await expect(page.getByText(/150\s*\/\s*400 XP/).first()).toBeVisible();
  } finally {
    await studioContext.close();
    await qaContext.close();
  }
});
