import { expect, test } from '@playwright/test';
import { connectDatabase } from '@gp/db';
import { builds } from '@gp/db/studio';
import { mkdtemp, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { catalogEnv, portalOrigin } from '../game-edge-env.js';
import { loginFixture, sampleArchive, waveFixtures } from '../support/wave.js';

test('Studio uploads a game via UI, QA plays and publishes it, and the portal lists it', async ({ page, browser }) => {
  test.setTimeout(90_000);
  const fixture = waveFixtures();
  const qaContext = await browser.newContext({ baseURL: portalOrigin });
  const qa = await qaContext.newPage();
  const adminContext = await browser.newContext({
    baseURL: portalOrigin,
    extraHTTPHeaders: { 'x-forwarded-for': `198.18.${parseInt(fixture.releaseSlug.slice(-4, -2), 16)}.${parseInt(fixture.releaseSlug.slice(-2), 16)}` },
  });
  const admin = await adminContext.newPage();
  const zipDir = await mkdtemp(join(tmpdir(), 'gp-wave-a-ui-'));
  try {
    await loginFixture(page.request, fixture.author);
    await loginFixture(qa.request, fixture.qa);

    await page.goto('/studio');
    await page.getByTestId('studio-name').fill(fixture.studioName);
    await page.getByRole('checkbox', { name: 'I accept the publishing agreement' }).check();
    await page.getByTestId('create-studio').click();
    await expect(page.getByText('Studio approval pending.')).toBeVisible();

    await qa.goto('/admin');
    const studioRow = qa.locator('li', { hasText: fixture.studioName });
    await studioRow.getByRole('button', { name: 'Approve' }).click();
    await expect(qa.getByRole('status')).toContainText('Studio application reviewed.');

    const title = 'Wave A Target Tap';
    await page.reload();
    await expect(page.getByTestId('add-game')).toBeVisible();
    await page.getByTestId('add-game').click();
    const form = page.getByTestId('game-metadata');
    await form.locator('input[name="slug"]').fill(fixture.releaseSlug);
    await form.getByLabel('Title (EN)', { exact: true }).fill(title);
    await form.getByLabel('Title (VI)', { exact: true }).fill(title);
    await form.getByLabel('Description (EN)', { exact: true }).fill('A test build submitted by Studio.');
    await form.getByLabel('Description (VI)', { exact: true }).fill('Bản thử nghiệm do Studio gửi.');
    await form.getByRole('button', { name: 'Save game' }).click();
    await expect(page.getByRole('status')).toContainText('Game saved.');

    const zip = await sampleArchive();
    const zipPath = join(zipDir, 'build.zip');
    await writeFile(zipPath, zip);
    await page.getByTestId('new-build').first().click();
    await page.getByTestId('build-version').fill('1.0.0');
    await page.getByTestId('build-file').setInputFiles(zipPath);
    await page.getByTestId('submit-build').click();
    await expect(page.getByRole('status')).toContainText('Build uploaded.');
    await expect(page.getByRole('button', { name: 'Send for review' })).toBeDisabled({ timeout: 20_000 });
    await page.getByRole('button', { name: 'Play preview' }).click();
    const studioPreview = page.frameLocator('iframe[title="Studio build preview"]');
    await expect(studioPreview.getByRole('status', { name: 'SDK status' })).toHaveText('Connected to portal');
    await studioPreview.getByRole('button', { name: 'Start game' }).click();
    await page.getByRole('button', { name: 'Send for review' }).click();
    await expect(page.getByText('In QA')).toBeVisible();
    await expect(page.getByRole('status')).toContainText('Build sent for review.');

    await qa.goto('/admin');
    await qa.getByRole('button', { name: new RegExp(title) }).click();
    await qa.getByRole('button', { name: 'Open preview' }).click();
    const preview = qa.frameLocator('iframe');
    await expect(preview.getByRole('status', { name: 'SDK status' })).toHaveText('Connected to portal');
    await preview.getByRole('button', { name: 'Start game' }).click();
    await expect(qa.getByRole('button', { name: 'Publish build' })).toBeEnabled();
    await qa.getByRole('button', { name: 'Publish build' }).click();
    await expect(qa.getByRole('status')).toContainText('Build published.');

    await expect.poll(async () => (await page.request.get(`/game/${fixture.releaseSlug}`)).status(), { timeout: 15_000 }).toBe(200);
    await page.goto('/browse?q=Wave+A+Target+Tap');
    await expect(page.getByRole('link', { name: title })).toBeVisible();
    await page.getByRole('link', { name: title }).click();
    await expect(page.getByRole('button', { name: 'Start playing' })).toBeVisible();

    const report = `Controller input stops responding ${fixture.releaseSlug}`;
    await admin.goto(`/game/${fixture.releaseSlug}`);
    await admin.getByRole('button', { name: 'Report a problem' }).click();
    await admin.getByLabel('Describe the problem').fill(report);
    await admin.getByRole('button', { name: 'Send report' }).click();
    await expect(admin.getByText('Report sent.')).toBeVisible();
    await qa.goto('/admin/reports');
    const queued = qa.locator('article').filter({ hasText: report });
    await expect(queued).toBeVisible();
    await queued.getByRole('button', { name: 'Resolve report' }).click();
    await expect(queued).toHaveCount(0);

    await loginFixture(admin.request, fixture.admin);
    const result = await admin.request.get('/api/qa/admin/games');
    const { games } = await result.json() as { games: Array<{ id: string; slug: string; featuredRank: number | null; status: string }> };
    const release = games.find((game) => game.slug === fixture.releaseSlug)!;
    const original = games.filter((game) => game.featuredRank !== null && game.status === 'published')
      .sort((a, b) => a.featuredRank! - b.featuredRank!).map(({ id }) => id);
    try {
      await admin.goto('/admin/featured');
      await admin.getByLabel('Hero game').selectOption(release.id);
      await admin.getByRole('button', { name: 'Save featured games' }).click();
      await expect(admin.getByText('Changes saved.')).toBeVisible();
      const featured = await admin.request.get('/api/qa/admin/games');
      expect((await featured.json()).games).toContainEqual(expect.objectContaining({ id: release.id, featuredRank: 0 }));

      await admin.goto('/admin/house-ads');
      await admin.getByRole('button', { name: 'New house ad' }).click();
      await admin.getByLabel('Game', { exact: true }).selectOption(release.id);
      await admin.getByLabel('Title (EN)').fill('Play the new release');
      await admin.getByLabel('Title (VI)').fill('Chơi bản mới');
      await admin.getByLabel('Image URL').fill('/catalog-art/d04d2a8ab61e.jpg');
      await admin.getByRole('button', { name: 'Save ad' }).click();
      await expect(admin.getByText('Play the new release')).toBeVisible();
      const creative = await page.request.get('/api/catalog/house-ad');
      expect(await creative.json()).toMatchObject({ ad: { title: { en: 'Play the new release' }, slug: fixture.releaseSlug } });
    } finally {
      const reset = await admin.request.put('/api/qa/admin/featured', { headers: { origin: portalOrigin }, data: { gameIds: original } });
      expect(reset.ok()).toBe(true);
    }
  } finally {
    await rm(zipDir, { recursive: true, force: true });
    await qaContext.close();
    await adminContext.close();
  }
});

test('Studio manages game settings, walks through the upload wizard, recovers on 409/503, and enforces membership', async ({ browser }) => {
  test.setTimeout(90_000);
  const fixture = waveFixtures();
  const studioContext = await browser.newContext({
    baseURL: portalOrigin,
    extraHTTPHeaders: { 'x-forwarded-for': '203.0.113.110' },
  });
  const outsiderContext = await browser.newContext({
    baseURL: portalOrigin,
    extraHTTPHeaders: { 'x-forwarded-for': '203.0.113.111' },
  });
  const zipDir = await mkdtemp(join(tmpdir(), 'gp-s3-wizard-'));

  try {
    const page = await studioContext.newPage();
    const outsider = await outsiderContext.newPage();
    await loginFixture(page.request, fixture.studio);
    await loginFixture(outsider.request, fixture.profile);

    const { studios } = await (await page.request.get('/api/studio')).json() as {
      studios: Array<{ id: string; status: string }>;
    };
    const studioId = studios.find((s) => s.status === 'approved')?.id;
    expect(studioId).toBeTruthy();

    await page.goto('/studio');
    await expect(page.getByText(/\?ref=/).first()).toBeVisible();
    await page.getByRole('link', { name: 'SDK & Docs' }).click();
    await expect(page).toHaveURL(/\/docs\/sdk$/);
    await expect(page.getByRole('heading', { name: 'GPSDK v1 Integration Documentation' })).toBeVisible();

    const slug = `s3-wiz-${crypto.randomUUID().slice(0, 8)}`;
    const title = `S3 Wizard ${slug.slice(-4)}`;
    const createRes = await page.request.post(`/api/studio/${studioId}/games`, {
      headers: { origin: portalOrigin },
      data: {
        slug,
        title: { en: title, vi: title },
        description: { en: 'Wizard verification game.', vi: 'Game kiểm thử wizard.' },
        categoryId: 'action',
        coverUrl: '',
        controls: [],
        backendOrigins: [],
        achievements: [],
        leaderboards: [],
      },
    });
    expect(createRes.ok(), await createRes.text()).toBe(true);
    const { game } = await createRes.json() as { game: { id: string } };

    // Non-member cannot view game details or upload wizard.
    await outsider.goto(`/studio/games/${game.id}`);
    await expect(outsider.locator('main [role="alert"]')).toContainText('Game not found or unavailable');
    await expect(outsider.getByText(title)).toHaveCount(0);
    await outsider.goto(`/studio/games/${game.id}/builds/new`);
    await expect(outsider.locator('main [role="alert"]')).toContainText('Game not found or unavailable');

    const { maxBuildBytes } = await (await page.request.get(`/api/studio/games/${game.id}`)).json() as { maxBuildBytes: number };
    const zipPath = join(zipDir, 'build.zip');
    const txtPath = join(zipDir, 'notes.txt');
    const oversizeZipPath = join(zipDir, 'oversize.zip');
    await writeFile(zipPath, await sampleArchive());
    await writeFile(txtPath, 'not a zip');
    await writeFile(oversizeZipPath, Buffer.from('PK\x03\x04'));
    await truncate(oversizeZipPath, maxBuildBytes + 1024);

    // Step 1 -> Step 2 -> back -> Step 3 -> submit build.
    await page.goto(`/studio/games/${game.id}/builds/new`);
    await expect(page.locator('main').getByText(title)).toBeVisible();
    await page.getByTestId('wizard-version').fill('1.0.0');
    await page.getByLabel('Display mode (game-wide setting)').selectOption('portrait');
    await page.getByRole('button', { name: 'Save display mode' }).click();
    await expect(page.getByRole('status')).toContainText('Display mode saved.');
    await page.getByRole('button', { name: 'Continue to ZIP package' }).click();

    await page.getByTestId('wizard-file').setInputFiles(txtPath);
    await expect(page.locator('main [role="alert"]')).toContainText('Build must be a .zip archive.');
    await page.getByTestId('wizard-file').setInputFiles(oversizeZipPath);
    await expect(page.locator('main [role="alert"]')).toContainText('exceeds the');
    await page.getByTestId('wizard-file').setInputFiles(zipPath);
    await expect(page.getByText('build.zip')).toBeVisible();

    await page.getByRole('button', { name: 'Back' }).click();
    await expect(page.getByTestId('wizard-version')).toHaveValue('1.0.0');
    await page.getByRole('button', { name: 'Continue to ZIP package' }).click();
    await expect(page.getByText('build.zip')).toBeVisible();

    await page.getByRole('button', { name: 'Continue to review' }).click();
    await expect(page.getByText('Portrait (9:16)')).toBeVisible();
    await page.getByTestId('wizard-submit').click();
    await expect(page).toHaveURL(new RegExp(`/studio/games/${game.id}$`));

    // Detail page: preview respects portrait displayMode, records test, and submits for review.
    await expect(page.getByRole('button', { name: 'Send for review' })).toBeDisabled({ timeout: 20_000 });
    await page.getByRole('button', { name: 'Play preview' }).click();
    await expect(page.locator('[data-display-mode="portrait"][data-frame-orientation="portrait"]')).toBeVisible();
    const preview = page.frameLocator('iframe[title="Studio build preview"]');
    await expect(preview.getByRole('status', { name: 'SDK status' })).toHaveText('Connected to portal');
    await preview.getByRole('button', { name: 'Start game' }).click();
    await expect(page.getByRole('button', { name: 'Send for review' })).toBeEnabled();
    await page.getByRole('button', { name: 'Send for review' }).click();
    await expect(page.getByText('In QA')).toBeVisible();

    // Separate ad toggles persist across reload.
    await page.getByLabel('Pre-roll Video Ads').uncheck();
    await page.getByRole('button', { name: 'Save pre-roll' }).click();
    await expect(page.getByRole('status')).toContainText('Pre-roll setting saved.');
    await page.getByLabel('Rewarded Video Ads').uncheck();
    await page.getByRole('button', { name: 'Save rewarded' }).click();
    await expect(page.getByRole('status')).toContainText('Rewarded setting saved.');

    await page.reload();
    await expect(page.getByLabel('Display mode')).toHaveValue('portrait');
    await expect(page.getByLabel('Pre-roll Video Ads')).not.toBeChecked();
    await expect(page.getByLabel('Rewarded Video Ads')).not.toBeChecked();

    await page.getByRole('button', { name: 'Edit leaderboards' }).click();
    await expect(page.getByTestId('game-metadata')).toBeVisible();

    // 409 recovery in wizard reconciles existing v1.0.0 build, and editing version clears stale reconciliation.
    await page.goto(`/studio/games/${game.id}/builds/new`);
    await page.getByTestId('wizard-version').fill('1.0.0');
    await page.getByRole('button', { name: 'Continue to ZIP package' }).click();
    await page.getByTestId('wizard-file').setInputFiles(zipPath);
    await page.getByRole('button', { name: 'Continue to review' }).click();
    await page.getByTestId('wizard-submit').click();
    await expect(page.getByRole('status')).toContainText('already recorded in history');
    await expect(page.getByRole('link', { name: 'Open build in game details' })).toBeVisible();
    await expect(page.getByTestId('wizard-submit')).toBeDisabled();

    await page.getByRole('button', { name: 'Back' }).click();
    await page.getByRole('button', { name: 'Back' }).click();
    await page.getByTestId('wizard-version').fill('1.0.2');
    await page.getByRole('button', { name: 'Continue to ZIP package' }).click();
    await expect(page.getByText('build.zip')).toBeVisible();
    await page.getByRole('button', { name: 'Continue to review' }).click();
    await expect(page.getByRole('link', { name: 'Open build in game details' })).toHaveCount(0);
    await expect(page.getByTestId('wizard-submit')).toBeEnabled();
    await page.getByTestId('wizard-submit').click();
    await expect(page).toHaveURL(new RegExp(`/studio/games/${game.id}$`));

    // Studio preview respects rewardedEnabled=false on both detail page and dashboard.
    await expect(page.getByRole('button', { name: 'Play preview' })).toBeVisible({ timeout: 20_000 });
    await page.getByRole('button', { name: 'Play preview' }).click();
    await expect(page.locator('[data-display-mode="portrait"][data-frame-orientation="portrait"]')).toBeVisible();
    const detailRewardedPreview = page.frameLocator('iframe[title="Studio build preview"]');
    await expect(detailRewardedPreview.getByRole('status', { name: 'SDK status' })).toHaveText('Connected to portal');
    const detailRewardedOutcome = await detailRewardedPreview.locator('body').evaluate(() => new Promise<{ finished: boolean; error: string | null }>((resolve) => {
      const sdk = (window as Window & {
        GPSDK?: { ad: { requestAd(type: 'midgame' | 'rewarded', cb: { adFinished?: () => void; adError?: (code: string) => void }): void } };
      }).GPSDK!;
      sdk.ad.requestAd('rewarded', {
        adFinished: () => resolve({ finished: true, error: null }),
        adError: (code) => resolve({ finished: false, error: code }),
      });
    }));
    expect(detailRewardedOutcome).toEqual({ finished: false, error: 'adsDisabled' });
    await expect(page.getByText('Preview advertisement')).toHaveCount(0);
    await page.getByRole('button', { name: 'Close preview' }).click();

    await page.goto('/studio');
    const dashboardBuildRow = page.locator('li', { hasText: title }).filter({ hasText: '1.0.2' });
    await dashboardBuildRow.getByRole('button', { name: 'Play preview' }).click();
    await expect(page.locator('[data-display-mode="portrait"][data-frame-orientation="portrait"]')).toBeVisible();
    const dashPreview = page.frameLocator('iframe[title="Studio build preview"]');
    await expect(dashPreview.getByRole('status', { name: 'SDK status' })).toHaveText('Connected to portal');
    const dashRewardedOutcome = await dashPreview.locator('body').evaluate(() => new Promise<{ finished: boolean; error: string | null }>((resolve) => {
      const sdk = (window as Window & {
        GPSDK?: { ad: { requestAd(type: 'midgame' | 'rewarded', cb: { adFinished?: () => void; adError?: (code: string) => void }): void } };
      }).GPSDK!;
      sdk.ad.requestAd('rewarded', {
        adFinished: () => resolve({ finished: true, error: null }),
        adError: (code) => resolve({ finished: false, error: code }),
      });
    }));
    expect(dashRewardedOutcome).toEqual({ finished: false, error: 'adsDisabled' });
    await expect(page.getByText('Preview advertisement')).toHaveCount(0);
    await page.getByRole('button', { name: 'Close preview' }).click();

    // 503 queue failure recovery: when build is stored in 'uploaded', wizard offers Retry checks.
    await page.goto(`/studio/games/${game.id}/builds/new`);
    await page.getByTestId('wizard-version').fill('1.0.1');
    await page.getByRole('button', { name: 'Continue to ZIP package' }).click();
    await page.getByTestId('wizard-file').setInputFiles(zipPath);
    await page.getByRole('button', { name: 'Continue to review' }).click();
    const { db, close } = connectDatabase(catalogEnv.DATABASE_URL);
    try {
      let intercepted = false;
      await page.route(`**/api/studio/games/${game.id}/builds`, async (route) => {
        if (!intercepted && route.request().method() === 'POST') {
          intercepted = true;
          await db.insert(builds).values({
            id: crypto.randomUUID(),
            gameId: game.id,
            version: '1.0.1',
            size: zipPath.length,
            status: 'uploaded',
          });
          await route.fulfill({
            status: 503,
            contentType: 'application/json',
            body: JSON.stringify({ message: 'Build queue unavailable. Retry submission.' }),
          });
          return;
        }
        await route.continue();
      });
      await page.getByTestId('wizard-submit').click();
      await expect(page.getByRole('status')).toContainText('already recorded in history');
      const retryBtn = page.getByRole('button', { name: 'Retry checks' });
      await expect(retryBtn).toBeVisible();
      await retryBtn.click();
      await expect(page.getByRole('status')).toContainText('Build checks queued.');
    } finally {
      await close();
    }
  } finally {
    await rm(zipDir, { recursive: true, force: true });
    await studioContext.close();
    await outsiderContext.close();
  }
});
