import { expect, test, type APIRequestContext } from '@playwright/test';
import { connectDatabase } from '@gp/db';
import { ensureEventsPartition, events } from '@gp/db/events';
import { catalogEnv, gameEdgeEnv, portalOrigin } from '../game-edge-env.js';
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
    await expect.poll(async () => (await studioClient.request.get(`/api/studio/builds/${build.id}/preview`)).status(), { timeout: 20_000 }).toBe(200);
    await post(studioClient.request, `/api/studio/builds/${build.id}/tested`, {});
    await post(studioClient.request, `/api/studio/builds/${build.id}/submit`, {});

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
    await page.getByRole('checkbox', { name: 'I am at least 13 years old' }).check();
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

test('a studio uploads a build larger than 10 MB through the portal /api rewrite', async ({ browser }) => {
  test.setTimeout(90_000);
  const fixture = waveFixtures();
  const context = await browser.newContext({ baseURL: portalOrigin, extraHTTPHeaders: { 'x-forwarded-for': '203.0.113.103' } });
  try {
    const { request } = await context.newPage();
    await loginFixture(request, fixture.studio);
    const { studios } = await (await request.get('/api/studio')).json() as { studios: Array<{ id: string; status: string }> };
    const studioId = studios.find((s) => s.status === 'approved')?.id;
    expect(studioId).toBeTruthy();
    const slug = `wave-b-large-${crypto.randomUUID().slice(0, 8)}`;
    const { game } = await post(request, `/api/studio/${studioId}/games`, {
      slug,
      title: { en: 'Large Build', vi: 'Bản build lớn' },
      description: { en: 'Upload size verification game.', vi: 'Trò chơi kiểm tra dung lượng upload.' },
      categoryId: 'action',
      coverUrl: '',
      controls: [],
      backendOrigins: [],
      achievements: [],
      leaderboards: [],
    });

    // Next.js proxies rewritten requests with a 10 MB body clone by default; 12 MB must arrive whole.
    const zip = await sampleArchive({ paddingBytes: 12 * 1024 * 1024 });
    expect(zip.length).toBeGreaterThan(12 * 1024 * 1024);
    const uploaded = await request.post(`/api/studio/games/${game.id}/builds`, {
      headers: { origin: portalOrigin },
      multipart: { version: '1.0.0', file: { name: 'build.zip', mimeType: 'application/zip', buffer: zip } },
    });
    expect(uploaded.status(), await uploaded.text()).toBe(201);
    const { build } = await uploaded.json() as { build: { status: string; size: number } };
    expect(build).toMatchObject({ status: 'uploaded', size: zip.length });
  } finally {
    await context.close();
  }
});

test('a game asks a signed-in player to link their account through the portal modal', async ({ page }) => {
  const fixture = waveFixtures();
  const gameOrigin = gameEdgeEnv.GAME_ORIGIN_PATTERN.replace('{gameId}', 'sample');
  const gameFrame = () => page.frames().find((frame) => frame.url().startsWith(gameOrigin));
  const ask = () => gameFrame()!.evaluate(() =>
    (window as unknown as { GPSDK: { user: { showAccountLinkPrompt: () => Promise<{ response: string }> } } })
      .GPSDK.user.showAccountLinkPrompt());
  const play = async () => {
    await page.goto('/game/neon-drift-2099');
    await page.getByRole('button', { name: 'Start playing' }).click();
    await page.getByRole('dialog', { name: 'Advertisement' }).getByRole('button', { name: 'Continue to game' }).click();
    await expect(page.frameLocator('iframe[title="Neon Drift 2099"]').getByRole('status', { name: 'SDK status' }))
      .toHaveText('Connected to portal');
    expect(gameFrame()).toBeDefined();
  };
  const prompt = page.getByRole('dialog', { name: 'Link your account?' });

  // Guests are never prompted.
  await play();
  expect(await ask()).toEqual({ response: 'no' });
  await expect(prompt).toBeHidden();

  await loginFixture(page.request, fixture.profile);
  await play();
  const accepted = ask();
  await expect(prompt).toBeVisible();
  await prompt.getByRole('button', { name: 'Link account' }).click();
  expect(await accepted).toEqual({ response: 'yes' });
  await expect(prompt).toBeHidden();

  const declined = ask();
  await expect(prompt).toBeVisible();
  await page.keyboard.press('Escape');
  expect(await declined).toEqual({ response: 'no' });
  await expect(prompt).toBeHidden();

  const later = ask();
  await expect(prompt).toBeVisible();
  await prompt.getByRole('button', { name: 'Not now' }).click();
  expect(await later).toEqual({ response: 'no' });
  await expect(prompt).toBeHidden();
});

test('the studio dashboard shows the average SDK launch time', async ({ browser }) => {
  const fixture = waveFixtures();
  const context = await browser.newContext({ baseURL: portalOrigin, extraHTTPHeaders: { 'x-forwarded-for': '203.0.113.104' } });
  const { db, close } = connectDatabase(catalogEnv.DATABASE_URL);
  try {
    const page = await context.newPage();
    await loginFixture(page.request, fixture.studio);
    const { studios } = await (await page.request.get('/api/studio')).json() as { studios: Array<{ id: string; status: string }> };
    const studioId = studios.find((s) => s.status === 'approved')?.id;
    expect(studioId).toBeTruthy();
    const { game } = await post(page.request, `/api/studio/${studioId}/games`, {
      slug: `wave-b-launch-${crypto.randomUUID().slice(0, 8)}`,
      title: { en: 'Launch Timing', vi: 'Thời gian khởi chạy' },
      description: { en: 'Launch time verification game.', vi: 'Trò chơi kiểm tra thời gian khởi chạy.' },
      categoryId: 'action', coverUrl: '', controls: [], backendOrigins: [], achievements: [], leaderboards: [],
    });
    const now = new Date();
    const today = now.toISOString().slice(0, 10);
    await ensureEventsPartition(db, today);
    await db.insert(events).values([800, 1_600].map((ms) => ({
      id: crypto.randomUUID(), gameId: game.id as string, eventType: 'launch' as const, metadata: { ms }, eventDate: today, occurredAt: now,
    })));

    const analytics = page.waitForResponse((res) => /\/api\/studio\/[^/]+\/analytics/.test(res.url()) && res.ok());
    await page.goto('/studio');
    const { summary } = await (await analytics).json() as { summary: { launches: number; averageLaunchMs: number | null } };
    expect(summary.launches).toBeGreaterThanOrEqual(2);
    expect(summary.averageLaunchMs).not.toBeNull();
    const ms = summary.averageLaunchMs!;
    const expected = ms < 1_000
      ? new Intl.NumberFormat('en', { style: 'unit', unit: 'millisecond', maximumFractionDigits: 0 }).format(ms)
      : new Intl.NumberFormat('en', { style: 'unit', unit: 'second', maximumFractionDigits: 1 }).format(ms / 1_000);
    await expect(page.getByTestId('average-launch-time')).toHaveText(expected);
  } finally {
    await close();
    await context.close();
  }
});

test('player applies displayMode, prerollEnabled, rewardedEnabled, and session-start fallback', async ({ page, browser }) => {
  test.setTimeout(120_000);
  const fixture = waveFixtures();
  const studioContext = await browser.newContext({
    baseURL: portalOrigin,
    extraHTTPHeaders: { 'x-forwarded-for': '203.0.113.112' },
  });
  const qaContext = await browser.newContext({
    baseURL: portalOrigin,
    extraHTTPHeaders: { 'x-forwarded-for': '203.0.113.113' },
  });
  const slug = `s3-play-${crypto.randomUUID().slice(0, 8)}`;
  const title = `S3 Play ${slug.slice(-4)}`;

  try {
    const studioPage = await studioContext.newPage();
    const qaPage = await qaContext.newPage();
    await loginFixture(studioPage.request, fixture.studio);
    await loginFixture(qaPage.request, fixture.qa);

    const { studios } = await (await studioPage.request.get('/api/studio')).json() as {
      studios: Array<{ id: string; status: string }>;
    };
    const studioId = studios.find((s) => s.status === 'approved')?.id;
    expect(studioId).toBeTruthy();

    const { game } = await post(studioPage.request, `/api/studio/${studioId}/games`, {
      slug,
      title: { en: title, vi: title },
      description: { en: 'Playback settings verification.', vi: 'Kiểm thử cấu hình chơi.' },
      categoryId: 'action', coverUrl: '', controls: [], backendOrigins: [], achievements: [], leaderboards: [],
    });

    const patchRes = await studioPage.request.patch(`/api/studio/games/${game.id}/settings`, {
      headers: { origin: portalOrigin },
      data: { displayMode: 'portrait', prerollEnabled: false, rewardedEnabled: false },
    });
    expect(patchRes.ok(), await patchRes.text()).toBe(true);

    const zip = await sampleArchive();
    const uploaded = await studioPage.request.post(`/api/studio/games/${game.id}/builds`, {
      headers: { origin: portalOrigin },
      multipart: { version: '1.0.0', file: { name: 'build.zip', mimeType: 'application/zip', buffer: zip } },
    });
    expect(uploaded.status()).toBe(201);
    const { build } = await uploaded.json() as { build: { id: string } };
    await expect.poll(async () => (await studioPage.request.get(`/api/studio/builds/${build.id}/preview`)).status(), { timeout: 20_000 }).toBe(200);
    await post(studioPage.request, `/api/studio/builds/${build.id}/tested`, {});
    await post(studioPage.request, `/api/studio/builds/${build.id}/submit`, {});

    await qaPage.goto('/admin');
    await qaPage.getByRole('button', { name: new RegExp(title) }).click();
    await qaPage.getByRole('button', { name: 'Open preview' }).click();
    const qaFrame = qaPage.frameLocator('iframe');
    await expect(qaFrame.getByRole('status', { name: 'SDK status' })).toHaveText('Connected to portal');
    await qaFrame.getByRole('button', { name: 'Start game' }).click();
    await qaPage.getByRole('button', { name: 'Publish build' }).click();
    await expect(qaPage.getByRole('status')).toContainText('Build published.');
    await expect.poll(async () => (await page.request.get(`/game/${slug}`)).status(), { timeout: 15_000 }).toBe(200);

    // 1) Portrait + preroll disabled + rewarded disabled.
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/game/${slug}`);
    await page.getByRole('button', { name: 'Start playing' }).click();
    await expect(page.getByRole('dialog', { name: 'Advertisement' })).toHaveCount(0);

    const player = page.getByTestId('player');
    await expect(player).toHaveAttribute('data-display-mode', 'portrait');
    await expect(player).toHaveAttribute('data-frame-orientation', 'portrait');
    const gameIframe = page.locator(`iframe[title="${title}"]`);
    const frameLocator = page.frameLocator(`iframe[title="${title}"]`);
    await expect(frameLocator.getByRole('status', { name: 'SDK status' })).toHaveText('Connected to portal');

    const box = await gameIframe.boundingBox();
    expect(box).not.toBeNull();
    expect(Math.abs((box!.width / box!.height) - (9 / 16))).toBeLessThan(0.05);

    const rewardedOutcome = await frameLocator.locator('body').evaluate(() => new Promise<{ finished: boolean; error: string | null }>((resolve) => {
      const sdk = (window as Window & {
        GPSDK?: { ad: { requestAd(type: 'midgame' | 'rewarded', cb: { adFinished?: () => void; adError?: (code: string) => void }): void } };
      }).GPSDK!;
      sdk.ad.requestAd('rewarded', {
        adFinished: () => resolve({ finished: true, error: null }),
        adError: (code) => resolve({ finished: false, error: code }),
      });
    }));
    expect(rewardedOutcome).toEqual({ finished: false, error: 'adsDisabled' });

    // 2) Update to adaptive + preroll/rewarded enabled applies on next session and adapts to rotation.
    await studioPage.request.patch(`/api/studio/games/${game.id}/settings`, {
      headers: { origin: portalOrigin },
      data: { displayMode: 'adaptive', prerollEnabled: true, rewardedEnabled: true },
    });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/game/${slug}`);
    await page.getByRole('button', { name: 'Start playing' }).click();
    await expect(page.getByRole('dialog', { name: 'Advertisement' })).toBeVisible();
    await page.getByRole('button', { name: 'Continue to game' }).click();
    await expect(player).toHaveAttribute('data-display-mode', 'adaptive');
    await expect(player).toHaveAttribute('data-frame-orientation', 'portrait');

    await page.setViewportSize({ width: 844, height: 390 });
    await expect(player).toHaveAttribute('data-frame-orientation', 'landscape');

    // 3) Session-start failure fallback keeps game playable in landscape, skips preroll, disables rewarded.
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.route('**/api/player/sessions/start', (route) => route.abort());
    await page.goto(`/game/${slug}`);
    await page.getByRole('button', { name: 'Start playing' }).click();
    await expect(page.getByRole('dialog', { name: 'Advertisement' })).toHaveCount(0);
    await expect(player).toHaveAttribute('data-display-mode', 'landscape');
    await expect(player).toHaveAttribute('data-frame-orientation', 'landscape');
    await expect(frameLocator.getByRole('status', { name: 'SDK status' })).toHaveText('Connected to portal');
    const fallbackRewarded = await frameLocator.locator('body').evaluate(() => new Promise<string>((resolve) => {
      const sdk = (window as Window & {
        GPSDK?: { ad: { requestAd(type: 'midgame' | 'rewarded', cb: { adFinished?: () => void; adError?: (code: string) => void }): void } };
      }).GPSDK!;
      sdk.ad.requestAd('rewarded', {
        adFinished: () => resolve('finished'),
        adError: (code) => resolve(code),
      });
    }));
    expect(fallbackRewarded).toBe('adsDisabled');
  } finally {
    await studioContext.close();
    await qaContext.close();
  }
});
