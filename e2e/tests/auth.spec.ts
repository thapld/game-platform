import { expect, test } from '@playwright/test';

test('a player verifies their email, signs in from a game, and receives its token', async ({ page, request }) => {
  const email = `portal-${crypto.randomUUID()}@example.test`;
  const password = `local-${crypto.randomUUID()}`;
  await page.goto('/register');
  await page.getByLabel('Display name').fill('Test Player');
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('checkbox', { name: 'I am at least 13 years old' }).check();
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('status')).toContainText('Check your email');

  const mailpit = process.env.MAILPIT_ORIGIN ?? 'http://127.0.0.1:8025';
  let messageId = '';
  await expect.poll(async () => {
    const result = await request.get(`${mailpit}/api/v1/search`, { params: { query: `to:${email}` } });
    if (!result.ok()) return '';
    messageId = (await result.json()).messages?.[0]?.ID ?? '';
    return messageId;
  }).not.toBe('');
  const message = await (await request.get(`${mailpit}/api/v1/message/${messageId}`)).json();
  const verifyUrl = String(message.Text).match(/https?:\/\/[^\s]+/)?.[0];
  expect(verifyUrl).toBeTruthy();
  await page.goto(verifyUrl!);
  await expect(page.getByRole('heading', { name: /Sign in/ })).toBeVisible();
  await page.goto('/game/neon-drift-2099');
  await page.getByRole('button', { name: 'Start playing' }).click();
  await page.getByRole('button', { name: 'Continue to game' }).click();
  const game = page.frameLocator('iframe[title="Neon Drift 2099"]');
  await expect(game.getByRole('status', { name: 'SDK status' })).toHaveText('Connected to portal');
  await game.locator('body').evaluate(() => {
    const { user } = (window as Window & { GPSDK?: { user: {
      addAuthListener(listener: (info: { username: string } | null) => void): void;
      showAuthPrompt(): Promise<boolean>;
    } } }).GPSDK!;
    user.addAuthListener((info) => { document.body.dataset.authenticated = String(Boolean(info?.username)); });
    return user.showAuthPrompt();
  });
  const dialog = page.getByRole('dialog', { name: 'Sign in to connect this game' });
  const [login] = await Promise.all([page.context().waitForEvent('page'), dialog.getByRole('link', { name: 'Sign in' }).click()]);
  await login.getByLabel('Email', { exact: true }).fill(email);
  await login.getByLabel('Password', { exact: true }).fill(password);
  await login.getByRole('button', { name: 'Sign in now' }).click();
  await expect(login.getByRole('heading', { name: 'Your account' })).toBeVisible();
  await expect(login.getByText(email, { exact: true })).toBeVisible();
  await expect(dialog).toBeHidden();
  await expect(game.locator('body')).toHaveAttribute('data-authenticated', 'true');
  const identity = await game.locator('body').evaluate(async () => {
    const { user } = (window as Window & { GPSDK?: { user: {
      getUser(): Promise<Record<string, string> | null>;
      getUserToken(): Promise<string | null>;
    } } }).GPSDK!;
    const info = await user.getUser();
    const token = await user.getUserToken();
    const payload = token ? JSON.parse(atob(token.split('.')[1].replaceAll('-', '+').replaceAll('_', '/'))) : {};
    return { fields: Object.keys(info ?? {}).sort(), audience: payload.aud };
  });
  expect(identity).toEqual({ fields: ['id', 'username'], audience: 'sample' });
});

test('a game can ask the portal to show a first-party sign-in prompt', async ({ page }) => {
  await page.goto('/game/neon-drift-2099');
  await page.getByRole('button', { name: 'Start playing' }).click();
  await page.getByRole('button', { name: 'Continue to game' }).click();
  const game = page.frameLocator('iframe[title="Neon Drift 2099"]');
  await expect(game.getByRole('status', { name: 'SDK status' })).toHaveText('Connected to portal');
  const result = await game.locator('body').evaluate(async () => {
    const { user } = (window as Window & { GPSDK?: {
      user: { isUserAccountAvailable: boolean; getUserToken(): Promise<string | null>; showAuthPrompt(): Promise<boolean> };
    } }).GPSDK!;
    return { available: user.isUserAccountAvailable, token: await user.getUserToken(), opened: await user.showAuthPrompt() };
  });
  expect(result).toEqual({ available: true, token: null, opened: true });
  const dialog = page.getByRole('dialog', { name: 'Sign in to connect this game' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/login');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
});

test('login and register forms never leak credentials into the URL when submitted with JS disabled', async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  try {
    for (const route of ['/login', '/register']) {
      await page.goto(route);
      const form = page.locator('form');
      await expect(form).toHaveAttribute('method', /post/i);
      if (route === '/register') await page.getByLabel('Display name').fill('NoJS Player');
      await page.getByLabel('Email', { exact: true }).fill('nojs@example.test');
      await page.getByLabel('Password', { exact: true }).fill('super-secret-password-123');
      await Promise.all([
        page.waitForLoadState('load'),
        form.evaluate((el) => (el as HTMLFormElement).submit()),
      ]);
      expect(page.url()).not.toContain('password');
      expect(page.url()).not.toContain('super-secret-password-123');
    }
  } finally {
    await context.close();
  }
});

test('registration links to localized terms, privacy and cookie information', async ({ page }) => {
  await page.goto('/vi/register');
  await page.getByRole('link', { name: 'Điều khoản' }).click();
  await expect(page.getByRole('heading', { name: 'Điều khoản sử dụng' })).toBeVisible();
  await page.getByRole('link', { name: 'Quyền riêng tư' }).click();
  await expect(page.getByRole('heading', { name: 'Quyền riêng tư' })).toBeVisible();
  await page.getByRole('link', { name: 'Cookie' }).click();
  await expect(page.getByRole('heading', { name: 'Cookie' })).toBeVisible();
});
