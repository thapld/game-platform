import { expect, type APIRequestContext } from '@playwright/test';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { gameEdgeEnv, portalOrigin } from '../game-edge-env.js';

type Credentials = { email: string; password: string };
export function waveFixtures() {
  const value = process.env.GP_WAVE_FIXTURES;
  if (!value) throw new Error('Wave A fixtures were not prepared');
  return JSON.parse(value) as {
    studio: Credentials; qa: Credentials; admin: Credentials; author: Credentials; profile: Credentials;
    releaseSlug: string; studioName: string; visualGameId: string; visualUploadGameId: string;
  };
}

export async function loginFixture(request: APIRequestContext, credentials: Credentials) {
  let response = await request.post('/api/auth/sign-in/email', { data: credentials, headers: { origin: portalOrigin } });
  if (response.status() === 429) {
    const retryAfter = Number(response.headers()['retry-after'] ?? '11');
    await new Promise((resolve) => setTimeout(resolve, (Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : 11) * 1000));
    response = await request.post('/api/auth/sign-in/email', { data: credentials, headers: { origin: portalOrigin } });
  }
  expect(response.ok(), `Fixture sign-in returned ${response.status()}`).toBe(true);
}

/** The sample build as a ZIP; `paddingBytes` adds a stored (uncompressed) random asset to make it larger. */
export async function sampleArchive({ paddingBytes = 0, sdkUrl = gameEdgeEnv.SDK_URL }: { paddingBytes?: number; sdkUrl?: string } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'gp-build-wave-'));
  const source = new URL('../../packages/sample-game/public/', import.meta.url);
  try {
    const index = await readFile(new URL('index.html', source), 'utf8');
    await writeFile(join(directory, 'index.html'), index.replace('@@SDK_URL@@', sdkUrl));
    for (const asset of ['game.js', 'style.css']) {
      await writeFile(join(directory, asset), await readFile(new URL(asset, source)));
    }
    const files = ['index.html', 'game.js', 'style.css'];
    if (paddingBytes > 0) {
      await writeFile(join(directory, 'padding.bin'), randomBytes(paddingBytes));
      files.push('padding.bin');
    }
    await promisify(execFile)('zip', ['-q', '-0', 'fixture.zip', ...files], { cwd: directory });
    return await readFile(join(directory, 'fixture.zip'));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
