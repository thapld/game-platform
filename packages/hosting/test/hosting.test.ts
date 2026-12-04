import { expect, test } from 'vitest';
import { assetHeaders, resolveAsset } from '../src/index.js';

const config = {
  portalOrigin: 'https://portal.example',
  sdkUrl: 'https://sdk.example/sdk.js',
};
const apiOrigin = 'https://api.example';

test.each([
  ['engine.wasm', 'application/wasm', null],
  ['engine.wasm.br', 'application/wasm', 'br'],
  ['engine.data.gz', 'application/octet-stream', 'gzip'],
  ['engine.js.gz', 'text/javascript; charset=utf-8', 'gzip'],
  ['index.html', 'text/html; charset=utf-8', null],
  ['Build/game.wasm', 'application/wasm', null],
  ['Build/game.wasm.br', 'application/wasm', 'br'],
  ['Build/game.data.gz', 'application/octet-stream', 'gzip'],
  ['assets/app.js', 'text/javascript; charset=utf-8', null],
])('sets content and cache headers for %s', (path, type, encoding) => {
  const headers = assetHeaders(path, { files: [path], backendOrigins: [] }, config);
  expect(headers.get('content-type')).toBe(type);
  expect(headers.get('content-encoding')).toBe(encoding);
  expect(headers.get('cache-control')).toBe(path === 'index.html' ? 'public, max-age=60' : 'public, max-age=31536000, immutable');
});

test('builds CSP from configured origins and the manifest', () => {
  const csp = assetHeaders('index.html', { files: ['index.html'], backendOrigins: ['https://scores.example:8443'] }, config).get('content-security-policy');
  expect(csp).toContain('frame-ancestors https://portal.example');
  expect(csp).toContain("connect-src 'self' https://scores.example:8443;");
  expect(csp).toContain("script-src 'self' https://sdk.example/sdk.js 'unsafe-eval' 'wasm-unsafe-eval'");
});

test('game CSP never grants direct access to the portal API origin', () => {
  // The SDK talks to portal APIs only through the host bridge, even when an API origin is configured elsewhere.
  const withApi = { ...config, apiOrigin } as typeof config;
  for (const path of ['index.html', 'Build/game.wasm.br']) {
    const csp = assetHeaders(path, { files: [path], backendOrigins: [] }, withApi).get('content-security-policy') ?? '';
    expect(csp).not.toContain(apiOrigin);
    expect(csp).toContain("connect-src 'self';");
  }
});

test('resolves a build on prefixed game origins', () => {
  const pattern = 'https://g-{gameId}.demotevi.space';
  expect(resolveAsset(new URL('https://g-abc.demotevi.space/demo/Build/game.wasm.br'), pattern))
    .toEqual({ gameId: 'abc', buildId: 'demo', path: 'Build/game.wasm.br', prefix: 'games/abc/demo/' });
  expect(resolveAsset(new URL('https://g-abc.demotevi.space.evil.com/demo/index.html'), pattern)).toBeNull();
  expect(resolveAsset(new URL('https://abc.demotevi.space/demo/index.html'), pattern)).toBeNull();
  expect(resolveAsset(new URL('http://g-abc.demotevi.space/demo/index.html'), pattern)).toBeNull();
});

test('resolves a build within the configured game origin', () => {
  expect(resolveAsset(new URL('https://sample.games.example/demo/assets/game.wasm'), 'https://{gameId}.games.example'))
    .toEqual({ gameId: 'sample', buildId: 'demo', path: 'assets/game.wasm', prefix: 'games/sample/demo/' });
  expect(resolveAsset(new URL('https://sample.other.example/demo/index.html'), 'https://{gameId}.games.example')).toBeNull();
});
