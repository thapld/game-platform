import { expect, test } from '@playwright/test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { portalOrigin } from '../game-edge-env.js';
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
