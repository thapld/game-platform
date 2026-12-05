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
    for (const [route, action] of [
      ['/login', '/api/auth/sign-in/email'],
      ['/register', '/api/auth/sign-up/email'],
    ] as const) {
      await page.goto(route);
      const form = page.locator('form');
      await expect(form).toHaveAttribute('method', /post/i);
      await expect(form).toHaveAttribute('action', action);
      if (route === '/register') await page.getByLabel('Display name').fill('NoJS Player');
      await page.getByLabel('Email', { exact: true }).fill('nojs@example.test');
      await page.getByLabel('Password', { exact: true }).fill('super-secret-password-123');
      const [request] = await Promise.all([
        page.waitForRequest((req) => req.isNavigationRequest() && new URL(req.url()).pathname === action),
        page.waitForURL((url) => url.pathname === action, { waitUntil: 'load' }),
        form.evaluate((el) => (el as HTMLFormElement).submit()),
      ]);
      expect(request.method()).toBe('POST');
      expect(request.url()).not.toContain('password');
      expect(request.url()).not.toContain('super-secret-password-123');
      expect(page.url()).not.toContain('password');
      expect(page.url()).not.toContain('super-secret-password-123');
    }
  } finally {
    await context.close();
  }
});

test('registration links to localized terms, privacy and cookie information', async ({ page }) => {
  await page.goto('/vi/register');
  await expect(page.getByRole('heading', { name: 'Tạo tài khoản mới' })).toBeVisible();
  await page.getByRole('link', { name: 'Điều khoản' }).click();
  await expect(page.getByRole('heading', { name: 'Điều khoản sử dụng' })).toBeVisible();
  await page.getByRole('link', { name: 'Quyền riêng tư' }).click();
  await expect(page.getByRole('heading', { name: 'Quyền riêng tư' })).toBeVisible();
  await page.getByRole('link', { name: 'Cookie' }).click();
  await expect(page.getByRole('heading', { name: 'Cookie' })).toBeVisible();
});

test('registration requires 13+ confirmation before submitting email or Google sign-up', async ({ page }) => {
  await page.route('**/api/player-auth/providers', (route) =>
    route.fulfill({ contentType: 'application/json', body: JSON.stringify({ google: true }) }));
  let registerPosts = 0;
  await page.route('**/api/auth/sign-up/email', async (route) => {
    registerPosts += 1;
    await route.continue();
  });

  await page.goto('/register');
  await expect(page.getByRole('heading', { name: 'Create your account' })).toBeVisible();
  const ageBox = page.getByRole('checkbox', { name: 'I am at least 13 years old' });
  const googleSignUp = page.getByRole('button', { name: 'Sign up with Google' });
  await expect(ageBox).not.toBeChecked();
  await expect(googleSignUp).toBeDisabled();

  await page.getByLabel('Display name').fill('Underage Guard');
  await page.getByLabel('Email', { exact: true }).fill(`guard-${crypto.randomUUID()}@example.test`);
  await page.getByLabel('Password', { exact: true }).fill(`local-${crypto.randomUUID()}`);
  await page.getByRole('button', { name: 'Create account' }).click();
  expect(registerPosts).toBe(0);

  await ageBox.check();
  await expect(googleSignUp).toBeEnabled();
});

test('forgot-password gives neutral feedback, resets via mailpit token, and signs in with the new password', async ({ page, request }) => {
  const email = `reset-${crypto.randomUUID()}@example.test`;
  const oldPassword = `old-${crypto.randomUUID()}`;
  const newPassword = `new-${crypto.randomUUID()}`;
  const mailpit = process.env.MAILPIT_ORIGIN ?? 'http://127.0.0.1:8025';

  await page.goto('/register');
  await page.getByLabel('Display name').fill('Reset Player');
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(oldPassword);
  await page.getByRole('checkbox', { name: 'I am at least 13 years old' }).check();
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('status')).toContainText('Check your email');

  let verifyId = '';
  await expect.poll(async () => {
    const res = await request.get(`${mailpit}/api/v1/search`, { params: { query: `to:${email}` } });
    if (!res.ok()) return '';
    verifyId = (await res.json()).messages?.[0]?.ID ?? '';
    return verifyId;
  }).not.toBe('');
  const verifyMsg = await (await request.get(`${mailpit}/api/v1/message/${verifyId}`)).json();
  const verifyUrl = String(verifyMsg.Text).match(/https?:\/\/[^\s]+/)?.[0];
  expect(verifyUrl).toBeTruthy();
  await page.goto(verifyUrl!);

  await page.getByRole('link', { name: 'Forgot password?' }).click();
  await expect(page).toHaveURL(/\/forgot-password$/);
  await expect(page.getByRole('heading', { name: 'Reset your password' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Back to sign in' })).toHaveAttribute('href', '/login');

  await page.getByLabel('Email', { exact: true }).fill(`unknown-${crypto.randomUUID()}@example.test`);
  await page.getByRole('button', { name: 'Send reset link' }).click();
  const unknownStatus = page.getByRole('status');
  await expect(unknownStatus).toContainText('If an account exists');
  const unknownText = await unknownStatus.textContent();

  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByRole('button', { name: 'Send reset link' }).click();
  const knownStatus = page.getByRole('status');
  await expect(knownStatus).toContainText('If an account exists');
  expect(await knownStatus.textContent()).toBe(unknownText);

  let resetId = '';
  await expect.poll(async () => {
    const res = await request.get(`${mailpit}/api/v1/search`, { params: { query: `to:${email}` } });
    if (!res.ok()) return '';
    const messages = (await res.json()).messages ?? [];
    const found = messages.find((m: { ID: string }) => m.ID !== verifyId);
    resetId = found?.ID ?? '';
    return resetId;
  }).not.toBe('');
  const resetMsg = await (await request.get(`${mailpit}/api/v1/message/${resetId}`)).json();
  const resetUrl = String(resetMsg.Text).match(/https?:\/\/[^\s]+/)?.[0];
  expect(resetUrl).toBeTruthy();

  await page.goto(resetUrl!);
  await expect(page.getByRole('heading', { name: 'Reset password' })).toBeVisible();
  await page.getByLabel('Password', { exact: true }).fill(newPassword);
  await page.getByRole('button', { name: 'Save new password' }).click();
  await expect(page).toHaveURL(/\/login\?reset=1$/);
  await expect(page.getByRole('status')).toContainText('Password changed');

  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(newPassword);
  await page.getByRole('button', { name: 'Sign in now' }).click();
  await expect(page.getByRole('heading', { name: 'Your account' })).toBeVisible();

  await page.goto('/vi/forgot-password');
  await expect(page.getByRole('heading', { name: 'Khôi phục mật khẩu' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Quay lại đăng nhập' })).toHaveAttribute('href', '/vi/login');
});
