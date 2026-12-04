import { expect, test, vi } from 'vitest';
import worker, { type Env } from '../src/worker.js';

test('R2 worker serves only manifest-listed build files', async () => {
  const manifestKey = 'games/sample/demo/__manifest.json';
  const assetKey = 'games/sample/demo/index.html';
  const get = vi.fn<Env['GAME_BUILDS']['get']>(async (key) => {
    if (key === manifestKey) {
      return { body: new Response('{}').body!, size: 2, json: async () => ({ files: ['index.html'], backendOrigins: [] }) };
    }
    if (key === assetKey) {
      return { body: new Response('Game').body!, size: 4, json: async () => null };
    }
    return null;
  });
  const env: Env = {
    GAME_BUILDS: { get, head: async () => ({ size: 4 }) },
    PORTAL_ORIGIN: 'https://portal.example',
    API_ORIGIN: 'https://api.example',
    SDK_URL: 'https://sdk.example/sdk.js',
    GAME_ORIGIN_PATTERN: 'https://{gameId}.games.example',
  };
  const response = await worker.fetch(new Request('https://sample.games.example/demo/'), env);
  expect(await response.text()).toBe('Game');
  expect(response.headers.get('content-security-policy')).toContain('frame-ancestors https://portal.example');
  const missing = await worker.fetch(new Request('https://sample.games.example/demo/hidden.js'), env);
  expect(missing.status).toBe(404);
  expect(get).not.toHaveBeenCalledWith('games/sample/demo/hidden.js');
  const head = await worker.fetch(new Request('https://sample.games.example/demo/', { method: 'HEAD' }), env);
  expect(head.headers.get('content-length')).toBe('4');
  expect(head.body).toBeNull();
});

test('R2 worker disables automatic body re-encoding on pre-compressed assets', async () => {
  const manifestKey = 'games/sample/demo/__manifest.json';
  const wasmBrKey = 'games/sample/demo/Build/game.wasm.br';
  const get = vi.fn<Env['GAME_BUILDS']['get']>(async (key) => {
    if (key === manifestKey) {
      return { body: new Response('{}').body!, size: 2, json: async () => ({ files: ['Build/game.wasm.br'], backendOrigins: [] }) };
    }
    if (key === wasmBrKey) {
      return { body: new Response('br-bytes').body!, size: 8, json: async () => null };
    }
    return null;
  });
  const env: Env = {
    GAME_BUILDS: { get, head: async () => ({ size: 8 }) },
    PORTAL_ORIGIN: 'https://portal.example',
    API_ORIGIN: 'https://api.example',
    SDK_URL: 'https://sdk.example/sdk.js',
    GAME_ORIGIN_PATTERN: 'https://{gameId}.games.example',
  };

  const OriginalResponse = globalThis.Response;
  const inits: Array<ResponseInit | undefined> = [];
  const SpyResponse = function (body?: BodyInit | null, init?: ResponseInit) {
    inits.push(init);
    return new OriginalResponse(body, init);
  } as unknown as typeof Response;
  SpyResponse.prototype = OriginalResponse.prototype;
  globalThis.Response = SpyResponse;
  try {
    const response = await worker.fetch(new Request('https://sample.games.example/demo/Build/game.wasm.br'), env);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/wasm');
    expect(response.headers.get('content-encoding')).toBe('br');
    expect(inits.some((init) => (init as ResponseInit & { encodeBody?: string })?.encodeBody === 'manual')).toBe(true);
  } finally {
    globalThis.Response = OriginalResponse;
  }
});
