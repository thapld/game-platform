import { expect, test } from '@playwright/test';
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';
import { loginFixture, waveFixtures } from '../support/wave.js';

const stitch = fileURLToPath(new URL('../../design/stitch/', import.meta.url));
const report = fileURLToPath(new URL('../visual-report/', import.meta.url));
const referenceArt = {
  'hero_neon_drift.jpg': '11c2bd126a3c.jpg', 'game_moto_x3m.jpg': '866e282b9b46.jpg',
  'game_smash_karts.jpg': 'e62d7bbb2714.jpg', 'game_sky_striker.jpg': 'd04d2a8ab61e.jpg',
  'game_dungeon_dash.jpg': 'f7dcee9955ed.jpg', 'game_pixel_soccer.jpg': '469394c59773.jpg',
  'game_block_blast.jpg': 'bb5b21036298.jpg', 'game_cozy_farm.jpg': '48e4af0a92ed.jpg',
};
const viewports = {
  desktop: { width: 1280, height: 900 },
  mobile: { width: 390, height: 844 },
};

test('renders Stitch references and compares implemented routes', async ({ page }) => {
  test.setTimeout(240_000);
  const percentLimit = Number(process.env.VISUAL_MAX_DIFF_PERCENT ?? '12');
  expect(percentLimit).toBeGreaterThanOrEqual(0);
  expect(percentLimit).toBeLessThanOrEqual(100);

  const fixtures = waveFixtures();
  const routes: Record<string, string> = {
    home: '/vi',
    browse: '/vi/browse?q=%C4%90ua+xe',
    game: '/vi/game/neon-drift-2099',
    'ad-overlay': '/vi/game/neon-drift-2099',
    login: '/vi/login',
    register: '/vi/register',
    'forgot-password': '/vi/forgot-password',
    profile: '/vi/profile',
    studio: '/vi/studio',
    'studio-game': `/vi/studio/games/${fixtures.visualGameId}`,
    'studio-upload': `/vi/studio/games/${fixtures.visualUploadGameId}/builds/new`,
    'admin-qa': '/vi/admin',
    'sdk-docs': '/vi/docs/sdk',
  };

  const screens = (await readdir(stitch)).sort().filter((name) =>
    /^(home|browse|game|login|register|forgot-password|profile|ad-overlay|studio|studio-upload|studio-game|admin-qa|sdk-docs)-(desktop|mobile)$/.test(name));
  expect(screens).toHaveLength(26);
  await rm(report, { recursive: true, force: true });
  await mkdir(report, { recursive: true });
  const rows: string[] = [];
  const aboveThreshold: string[] = [];
  let sessionRole: 'guest' | 'studio' | 'qa' | 'profile' = 'guest';

  for (const screen of screens) {
    const variant = screen.endsWith('-mobile') ? 'mobile' : 'desktop';
    const route = routes[screen.slice(0, -(variant.length + 1))];
    const { width, height } = viewports[variant];
    await page.setViewportSize({ width, height });
    const files = (await readdir(join(stitch, screen))).filter((file) => file.endsWith('.stripped.html'));
    expect(files, screen).toHaveLength(1);
    await page.goto(pathToFileURL(join(stitch, screen, files[0])).href, { waitUntil: 'load', timeout: 30_000 });
    // Some exports still point to expired image URLs even though Stitch supplied
    // the same named artwork with the other viewport export.
    await page.evaluate(async (art: Record<string, string>) => {
      for (const img of document.images) {
        const original = img.dataset.stitchOriginalSrc?.split('/').at(-1);
        if (img.naturalWidth === 0 && original && art[original]) {
          img.src = `../images/${art[original]}`;
        }
      }
      await Promise.allSettled(Array.from(document.images, (img) => img.decode()));
    }, referenceArt);
    const screenshot = { animations: 'disabled', caret: 'initial' } as const;
    const reference = await page.screenshot({ ...screenshot, path: join(report, `${screen}-stitch.png`) });
    const referenceCell = preview(screen, 'stitch', width);

    if (!route) {
      rows.push(`<tr><th>${screen}</th><td>${referenceCell}</td><td colspan="3">App screen pending</td></tr>`);
      continue;
    }

    const targetRole = screen.startsWith('studio-') ? 'studio'
      : screen.startsWith('admin-qa-') ? 'qa'
      : screen.startsWith('profile-') ? 'profile'
      : 'guest';
    if (targetRole !== sessionRole) {
      await page.context().clearCookies();
      if (targetRole === 'studio') await loginFixture(page.request, fixtures.studio);
      if (targetRole === 'qa') await loginFixture(page.request, fixtures.qa);
      if (targetRole === 'profile') await loginFixture(page.request, fixtures.profile);
      sessionRole = targetRole;
    }
    const response = await page.goto(route);
    expect(response?.ok(), route).toBe(true);
    if (screen.startsWith('ad-overlay-')) {
      await page.getByRole('button', { name: 'Bắt đầu chơi' }).click();
      await expect(page.getByRole('dialog', { name: 'Quảng cáo' })).toBeVisible();
    } else if (screen.startsWith('login-')) {
      await expect(page.getByRole('heading', { name: 'Đăng nhập Kinetic Play' })).toBeVisible();
    } else if (screen.startsWith('register-')) {
      await expect(page.getByRole('heading', { name: 'Tạo tài khoản mới' })).toBeVisible();
    } else if (screen.startsWith('forgot-password-')) {
      await expect(page.getByRole('heading', { name: 'Khôi phục mật khẩu' })).toBeVisible();
    } else if (screen.startsWith('studio-game-')) {
      await expect(page.getByText('Đang tải chi tiết trò chơi…')).toBeHidden();
      await expect(page.getByRole('heading', { name: 'Lịch sử bản dựng' })).toBeVisible();
    } else if (screen.startsWith('studio-upload-')) {
      await expect(page.getByText('Đang tải trình tải bản dựng…')).toBeHidden();
      await page.getByTestId('wizard-version').fill('2.4.0');
      await page.getByRole('button', { name: 'Tiếp tục chọn gói ZIP' }).click();
      await expect(page.getByRole('button', { name: 'Tiếp tục kiểm tra' })).toBeVisible();
    } else if (screen.startsWith('studio-')) {
      await expect(page.getByText('Đang tải Studio…')).toBeHidden();
      await expect(page.getByRole('heading', { name: 'Bản dựng đã gửi' })).toBeVisible();
    } else if (screen.startsWith('admin-qa-')) {
      await expect(page.getByRole('heading', { name: 'Kiểm tra tự động & SDK' })).toBeVisible();
    } else if (screen.startsWith('sdk-docs-')) {
      await expect(page.getByRole('heading', { name: 'Tài liệu tích hợp GPSDK v1' })).toBeVisible();
    } else if (screen.startsWith('profile-')) {
      await expect(page.getByRole('heading', { name: 'Minh Khoa' })).toBeVisible();
      await expect(page.getByText('Bậc thầy Drift')).toBeVisible();
    } else if (screen.startsWith('game-')) {
      await expect(page.getByRole('button', { name: 'Bắt đầu chơi' })).toBeVisible();
    } else {
      await expect(page.getByRole('heading', { name: /Neon Drift 2099|Kết quả tìm kiếm/ }).first()).toBeVisible();
    }
    await page.evaluate(async () => {
      // The screenshot fixture explicitly loads every image, including offscreen cards.
      const images = Array.from(document.images);
      for (const image of images) image.loading = 'eager';
      await Promise.allSettled(images.map((image) => image.decode()));
    });
    const actual = await page.screenshot({ ...screenshot, path: join(report, `${screen}-app.png`) });
    const diff = new PNG({ width, height });
    const pixels = pixelmatch(PNG.sync.read(reference).data, PNG.sync.read(actual).data, diff.data, width, height);
    const percent = 100 * pixels / (width * height);
    await writeFile(join(report, `${screen}-diff.png`), PNG.sync.write(diff));
    if (percent > percentLimit) aboveThreshold.push(`${screen}: ${percent.toFixed(2)}%`);
    rows.push(`<tr><th>${screen}</th><td>${referenceCell}</td><td>${preview(screen, 'app', width)}</td><td>${preview(screen, 'diff', width)}</td><td>${percent.toFixed(2)}% (${percent <= percentLimit ? 'within' : 'above'} threshold)</td></tr>`);
    console.log(`${screen}: ${percent.toFixed(2)}% pixels differ`);
  }

  await writeFile(join(report, 'index.html'), `<!doctype html>
<html lang="en"><meta charset="utf-8"><title>Stitch visual comparison</title>
<style>
  body { font: 16px system-ui; margin: 24px; }
  table { border-collapse: collapse; width: 100%; }
  th, td { text-align: left; vertical-align: top; padding: 12px; border-bottom: 1px solid #ddd; }
  img { max-width: 100%; height: auto; }
</style>
<h1>Stitch visual comparison</h1>
<p>Threshold ${percentLimit}%. The report compares the portal, sign-in, Studio, and QA on desktop and mobile. Expired reference images use the matching local Stitch export when available.</p>
<table><thead><tr><th>Screen</th><th>Stitch</th><th>App</th><th>Diff</th><th>Pixels changed</th></tr></thead>
<tbody>${rows.join('\n')}</tbody></table></html>`);
  console.log('e2e/visual-report/index.html');
  expect(aboveThreshold, 'Screens above the configured pixel threshold').toEqual([]);
});

function preview(screen: string, kind: string, width: number) {
  const file = `${screen}-${kind}.png`;
  return `<a href="${file}"><img src="${file}" width="${Math.round(width / 3)}" alt="${screen} ${kind}" loading="lazy"></a>`;
}
