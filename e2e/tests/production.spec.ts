import { X509Certificate } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import tls from 'node:tls';
import { expect, test, type Page } from '@playwright/test';
import { sampleArchive } from '../support/wave.js';
import { STUDIO_AGREEMENT_VERSION } from '@gp/db/studio-agreement';

function inspectServerCert(port: number, servername: string, ca: string) {
  return new Promise<{ fingerprint256: string; subjectaltname: string }>((resolve, reject) => {
    const socket = tls.connect({
      host: '127.0.0.1',
      port,
      servername,
      ca,
      rejectUnauthorized: true,
    });
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error(`TLS handshake timed out for ${servername}`));
    }, 10_000);
    socket.once('secureConnect', () => {
      clearTimeout(timer);
      const cert = socket.getPeerCertificate();
      socket.end();
      resolve({
        fingerprint256: cert.fingerprint256,
        subjectaltname: cert.subjectaltname ?? '',
      });
    });
    socket.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

test('Caddy presents distinct per-host TLS certificates by SNI', async () => {
  const portalUrl = new URL(process.env.GP_SMOKE_ORIGIN!);
  const port = Number(portalUrl.port || 443);
  const portalHost = portalUrl.hostname;
  const gameHost = process.env.GP_SMOKE_GAME_HOST!;
  const portalPem = await readFile(process.env.GP_SMOKE_PORTAL_CERT!, 'utf8');
  const gamePem = await readFile(process.env.GP_SMOKE_GAME_CERT!, 'utf8');
  const expectedPortal = new X509Certificate(portalPem);
  const expectedGame = new X509Certificate(gamePem);

  expect(expectedPortal.fingerprint256).not.toBe(expectedGame.fingerprint256);

  const presentedPortal = await inspectServerCert(port, portalHost, portalPem);
  expect(presentedPortal.fingerprint256).toBe(expectedPortal.fingerprint256);
  expect(presentedPortal.subjectaltname).toContain(`DNS:${portalHost}`);
  expect(presentedPortal.subjectaltname).not.toContain('DNS:*.games.local.test');

  const presentedGame = await inspectServerCert(port, gameHost, gamePem);
  expect(presentedGame.fingerprint256).toBe(expectedGame.fingerprint256);
  expect(presentedGame.subjectaltname).toContain('DNS:*.games.local.test');
  expect(presentedGame.subjectaltname).not.toContain(`DNS:${portalHost}`);

  await expect(inspectServerCert(port, portalHost, gamePem)).rejects.toThrow();
  await expect(inspectServerCert(port, gameHost, portalPem)).rejects.toThrow();
});

async function api<T>(page: Page, path: string, payload?: object) {
  const result = await page.evaluate(async ({ path, payload }) => {
    const response = await fetch(path, payload && {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return { code: response.status, data: await response.json() as T };
  }, { path, payload });
  expect(result.code, path).toBeLessThan(300);
  return result.data;
}

test('production portal serves the game and receives a large build through Caddy', async ({ page, browser, request }) => {
  test.setTimeout(90_000);
  const origin = process.env.GP_SMOKE_ORIGIN!;
  const mailpit = process.env.GP_SMOKE_MAILPIT!;
  const email = `studio-${crypto.randomUUID()}@example.test`;
  const password = `smoke-${crypto.randomUUID()}`;
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Neon Drift 2099' })).toBeVisible();
  const heroImage = page.locator('img[fetchpriority="high"]').first();
  await expect.poll(() => heroImage.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  expect(await api(page, '/api/health')).toEqual({ status: 'ok' });
  expect((await api<{ keys: { kty: string }[] }>(page, '/.well-known/jwks.json')).keys[0].kty).toBe('RSA');

  await page.goto('/game/neon-drift-2099');
  await page.getByRole('button', { name: 'Start playing' }).click();
  await expect(page.getByRole('dialog', { name: 'Advertisement' })).toBeVisible();
  await page.getByRole('button', { name: 'Continue to game' }).click();
  const frame = page.frameLocator('iframe');
  await expect(frame.getByRole('status', { name: 'SDK status' })).toHaveText('Connected to portal');
  const gameUrl = new URL((await page.locator('iframe').getAttribute('src'))!);
  expect(gameUrl.hostname).toBe('g-sample.games.local.test');

  await page.goto('/register');
  await page.getByLabel('Display name').fill('Production smoke developer');
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('checkbox', { name: 'I am at least 13 years old' }).check();
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('status')).toContainText('Check your email');

  let messageId: string | undefined;
  await expect.poll(async () => {
    const response = await request.get(`${mailpit}/api/v1/search`, { params: { query: `to:${email}` } });
    if (response.ok()) messageId = (await response.json()).messages?.[0]?.ID;
    return messageId;
  }, { timeout: 15_000 }).toBeTruthy();
  const message = await (await request.get(`${mailpit}/api/v1/message/${messageId}`)).json();
  const verificationUrl = new URL(String(message.Text).match(/https?:\/\/[^\s]+/)![0]);
  expect(verificationUrl.origin).toBe(origin);
  await page.goto(verificationUrl.href);
  await expect(page.getByRole('heading', { name: /Sign in/ })).toBeVisible();
  await api(page, '/api/auth/sign-in/email', { email, password });

  const { studio } = await api<{ studio: { id: string } }>(page, '/api/studio', {
    name: 'Smoke Studio', agreementVersion: STUDIO_AGREEMENT_VERSION,
  });
  const admin = await browser.newPage({ baseURL: origin, ignoreHTTPSErrors: true });
  try {
    await admin.goto('/login');
    await api(admin, '/api/auth/sign-in/email', {
      email: process.env.GP_SMOKE_ADMIN_EMAIL, password: process.env.GP_SMOKE_ADMIN_PASSWORD,
    });
    await api(admin, `/api/qa/studios/${studio.id}/review`, { decision: 'approve' });
  } finally {
    await admin.close();
  }
  const title = { en: 'Smoke build', vi: 'Bản dựng kiểm thử' };
  const { game } = await api<{ game: { id: string } }>(page, `/api/studio/${studio.id}/games`, {
    slug: 'production-smoke', title, description: title, categoryId: 'action', coverUrl: '',
    tags: [], controls: [], backendOrigins: [], achievements: [], leaderboards: [],
  });

  const archive = await sampleArchive({ paddingBytes: 11 * 1024 * 1024, sdkUrl: `${origin}/sdk/v1.js` });
  await page.goto('/studio');
  await page.getByTestId('new-build').first().click();
  await page.getByTestId('build-version').fill('1.0.0');
  await page.getByTestId('build-file').setInputFiles({ name: 'build.zip', mimeType: 'application/zip', buffer: archive });
  const uploaded = page.waitForResponse((response) =>
    new URL(response.url()).pathname === `/api/studio/games/${game.id}/builds` && response.request().method() === 'POST');
  await page.getByTestId('submit-build').click();
  const response = await uploaded;
  expect(response.status()).toBe(201);
  expect(await response.json()).toMatchObject({ build: { size: archive.byteLength } });
  await expect(page.getByText('Ready for preview')).toBeVisible({ timeout: 25_000 });
});
