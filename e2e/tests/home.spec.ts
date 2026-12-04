import { expect, test } from '@playwright/test';

for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
  test(`catalog home uses the expected navigation at ${viewport.width}px`, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });
    await page.setViewportSize(viewport);
    const response = await page.goto('/');
    expect(response?.status()).toBe(200);
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page.getByRole('main').getByRole('heading', { name: 'Neon Drift 2099' })).toBeVisible();
    const navigation = page.getByRole('navigation', {
      name: viewport.width === 1280 ? 'Main navigation' : 'Mobile navigation',
    });
    await expect(navigation.getByRole('link', { name: 'Home' })).toBeVisible();
    await expect(navigation.getByRole('link', { name: viewport.width === 1280 ? 'Saved' : 'Profile' })).toHaveAttribute('href', '/profile');
    if (viewport.width === 1280) {
      expect((await navigation.boundingBox())?.width).toBe(240);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport.width);
    expect(errors).toEqual([]);
  });
}

test('Vietnamese and dark mode work and the theme survives reload', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/');
  await page.getByRole('link', { name: 'Tiếng Việt' }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'vi');
  await expect(page.getByRole('link', { name: 'Trang chủ' })).toBeVisible();
  await page.getByRole('button', { name: 'Chế độ tối' }).click();
  await expect(page.locator('html')).toHaveClass('dark');
  await page.reload();
  await expect(page.getByRole('button', { name: 'Chế độ tối' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('link', { name: 'English' }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
});
