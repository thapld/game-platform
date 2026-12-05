import { X509Certificate } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import https from 'node:https';
import tls from 'node:tls';
import { expect, test, type Page } from '@playwright/test';
import { sampleArchive } from '../support/wave.js';
import { STUDIO_AGREEMENT_VERSION } from '@gp/db/studio-agreement';

function extractGameDomain(gameHost: string) {
  const dotIndex = gameHost.indexOf('.');
  expect(dotIndex).toBeGreaterThan(0);
  return gameHost.slice(dotIndex + 1);
}

function inspectServerCert(
  port: number,
  servername: string | undefined,
  ca: string,
  checkServerIdentity?: typeof tls.checkServerIdentity,
) {
  return new Promise<{ fingerprint256: string; subjectaltname: string }>((resolve, reject) => {
    const socket = tls.connect({
      host: '127.0.0.1',
      port,
      ...(servername ? { servername } : {}),
      ca,
      rejectUnauthorized: true,
      ...(checkServerIdentity ? { checkServerIdentity } : {}),
    });
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error(`TLS handshake timed out for ${servername ?? 'SNI-less connection'}`));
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

function httpsGet(port: number, servername: string | undefined, hostHeader: string, path: string, ca: string) {
  return new Promise<{ statusCode: number; body: string; fingerprint256: string }>((resolve, reject) => {
    const req = https.request({
      host: '127.0.0.1',
      port,
      path,
      method: 'GET',
      headers: { host: hostHeader },
      ca,
      rejectUnauthorized: true,
      ...(servername ? { servername } : {}),
      checkServerIdentity: () => undefined,
    }, (res) => {
      const fingerprint256 = (res.socket as tls.TLSSocket).getPeerCertificate().fingerprint256;
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => {
        resolve({
          statusCode: res.statusCode ?? 0,
          body: Buffer.concat(chunks).toString('utf8'),
          fingerprint256,
        });
      });
    });
    req.setTimeout(10_000, () => {
      req.destroy(new Error(`HTTPS GET timed out for ${hostHeader}${path}`));
    });
    req.on('error', reject);
    req.end();
  });
}

test('Caddy presents distinct per-host TLS certificates by SNI and returns 404 for SNI-less/unknown hosts', async () => {
  const portalUrl = new URL(process.env.GP_SMOKE_ORIGIN!);
  const port = Number(portalUrl.port || 443);
  const portalHost = portalUrl.hostname;
  const gameHost = process.env.GP_SMOKE_GAME_HOST!;
  const gameDomain = extractGameDomain(gameHost);
  const gameWildcardSan = `DNS:*.${gameDomain}`;
  const portalPem = await readFile(process.env.GP_SMOKE_PORTAL_CERT!, 'utf8');
  const gamePem = await readFile(process.env.GP_SMOKE_GAME_CERT!, 'utf8');
  const expectedPortal = new X509Certificate(portalPem);
  const expectedGame = new X509Certificate(gamePem);

  expect(expectedPortal.fingerprint256).not.toBe(expectedGame.fingerprint256);

  const presentedPortal = await inspectServerCert(port, portalHost, portalPem);
  expect(presentedPortal.fingerprint256).toBe(expectedPortal.fingerprint256);
  expect(presentedPortal.subjectaltname).toContain(`DNS:${portalHost}`);
  expect(presentedPortal.subjectaltname).not.toContain(gameWildcardSan);

  const presentedGame = await inspectServerCert(port, gameHost, gamePem);
  expect(presentedGame.fingerprint256).toBe(expectedGame.fingerprint256);
  expect(presentedGame.subjectaltname).toContain(gameWildcardSan);
  expect(presentedGame.subjectaltname).not.toContain(`DNS:${portalHost}`);

  await expect(inspectServerCert(port, portalHost, gamePem)).rejects.toMatchObject({
    code: 'DEPTH_ZERO_SELF_SIGNED_CERT',
  });
  await expect(inspectServerCert(port, gameHost, portalPem)).rejects.toMatchObject({
    code: 'DEPTH_ZERO_SELF_SIGNED_CERT',
  });

  const sniLessCert = await inspectServerCert(port, undefined, portalPem, () => undefined);
  expect(sniLessCert.fingerprint256).toBe(expectedPortal.fingerprint256);
  await expect(inspectServerCert(port, undefined, gamePem, () => undefined)).rejects.toMatchObject({
    code: 'DEPTH_ZERO_SELF_SIGNED_CERT',
  });

  for (const path of ['/', '/api/health']) {
    const sniLessResponse = await httpsGet(port, undefined, '127.0.0.1', path, portalPem);
    expect(sniLessResponse.fingerprint256).toBe(expectedPortal.fingerprint256);
    expect(sniLessResponse.statusCode).toBe(404);
    expect(sniLessResponse.body).toBe('');

    const unknownResponse = await httpsGet(port, 'unknown.local.test', 'unknown.local.test', path, portalPem);
    expect(unknownResponse.fingerprint256).toBe(expectedPortal.fingerprint256);
    expect(unknownResponse.statusCode).toBe(404);
    expect(unknownResponse.body).toBe('');
  }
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

test('production portal starts fixture-free, receives a large build through Caddy, publishes via QA, and plays on game-edge', async ({ page, browser, request }) => {
  test.setTimeout(120_000);
  const origin = process.env.GP_SMOKE_ORIGIN!;
  const port = new URL(origin).port;
  const gameHost = process.env.GP_SMOKE_GAME_HOST!;
  const gameDomain = extractGameDomain(gameHost);
  const gameOrigin = `https://${gameHost}${port ? `:${port}` : ''}`;
  const mailpit = process.env.GP_SMOKE_MAILPIT!;
  const email = `studio-${crypto.randomUUID()}@example.test`;
  const password = `smoke-${crypto.randomUUID()}`;

  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'All games' })).toBeVisible();
  await expect(page.getByText('Neon Drift 2099')).toHaveCount(0);
  expect(await api(page, '/api/health')).toEqual({ status: 'ok' });
  expect((await api<{ keys: { kty: string }[] }>(page, '/.well-known/jwks.json')).keys[0].kty).toBe('RSA');
  expect((await page.goto('/game/neon-drift-2099'))?.status()).toBe(404);

  const gameHealth = await page.goto(`${gameOrigin}/health`);
  expect(gameHealth?.status()).toBe(200);
  expect((await gameHealth?.text())?.trim()).toBe('ok');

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
  let buildId = '';
  try {
    await admin.goto('/login');
    await api(admin, '/api/auth/sign-in/email', {
      email: process.env.GP_SMOKE_ADMIN_EMAIL, password: process.env.GP_SMOKE_ADMIN_PASSWORD,
    });
    await api(admin, `/api/qa/studios/${studio.id}/review`, { decision: 'approve' });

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
    const body = await response.json() as { build: { id: string; size: number } };
    expect(body.build.size).toBe(archive.byteLength);
    buildId = body.build.id;
    await expect(page.getByText('Ready for preview')).toBeVisible({ timeout: 25_000 });

    await api(page, `/api/studio/builds/${buildId}/tested`, {});
    await api(page, `/api/studio/builds/${buildId}/submit`, {});

    const preview = await api<{ url: string }>(admin, `/api/qa/builds/${buildId}/preview`);
    expect(new URL(preview.url).hostname).toBe(`g-qa-${buildId}.${gameDomain}`);
    for (const event of ['init', 'loadingStop', 'gameplayStart'] as const) {
      await api(admin, `/api/qa/builds/${buildId}/runtime`, { event });
    }
    await api(admin, `/api/qa/builds/${buildId}/review`, { decision: 'approve' });
  } finally {
    await admin.close();
  }

  await page.goto('/browse');
  await expect(page.getByRole('link', { name: 'Smoke build' }).first()).toBeVisible();

  await page.goto('/game/production-smoke');
  await page.getByRole('button', { name: 'Start playing' }).click();
  await expect(page.getByRole('dialog', { name: 'Advertisement' })).toBeVisible();
  await page.getByRole('button', { name: 'Continue to game' }).click();
  const frame = page.frameLocator('iframe');
  await expect(frame.getByRole('status', { name: 'SDK status' })).toHaveText('Connected to portal', { timeout: 15_000 });
  const gameUrl = new URL((await page.locator('iframe').getAttribute('src'))!);
  expect(gameUrl.origin).toBe(gameOrigin);
  expect(gameUrl.pathname).toBe(`/${buildId}/`);
});
