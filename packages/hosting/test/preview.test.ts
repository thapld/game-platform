import { expect, test, vi } from 'vitest';
import { createGameHandler } from '../src/index.js';
import { signPreviewUrl } from '../src/preview.js';

const config = {
  portalOrigin: 'https://portal.example',
  apiOrigin: 'https://api.example',
  sdkUrl: 'https://portal.example/sdk.js',
  gameOriginPattern: 'https://{gameId}.games.example',
  previewSecret: 'local-fixture-preview-key-with-more-than-32-characters',
};

test('private previews only resolve on their scoped origin with a valid capability', async () => {
  const preview = await signPreviewUrl({ gameId: 'sample', buildId: 'demo-build', gameOriginPattern: config.gameOriginPattern, secret: config.previewSecret });
  const url = new URL(preview);
  expect(url.origin).toBe('https://qa-demo-build.games.example');
  const manifest = vi.fn(async (key: string) => key.startsWith('previews/') ? { files: ['index.html', 'game.js'], backendOrigins: [] } : null);
  const handler = createGameHandler({
    manifest,
    asset: async () => ({ body: new Response('fixture').body, size: 7 }),
  }, config);

  const asset = await handler(new Request(new URL('game.js', url)));
  expect(asset.status).toBe(200);
  expect(asset.headers.get('cache-control')).toBe('private, no-store');
  expect(asset.headers.get('referrer-policy')).toBe('no-referrer');
  expect(manifest).toHaveBeenCalledWith('previews/sample/demo-build/__manifest.json');
  expect((await handler(new Request(new URL('/demo-build/index.html', 'https://sample.games.example')))).status).toBe(404);

  const expired = await signPreviewUrl({ gameId: 'sample', buildId: 'demo-build', gameOriginPattern: config.gameOriginPattern, secret: config.previewSecret, now: Date.now() - 20 * 60_000 });
  expect((await handler(new Request(expired))).status).toBe(404);
});
