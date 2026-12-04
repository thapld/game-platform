import { createGameHandler, storageConfig, type GameStore } from '@gp/hosting';
import { request as httpRequest, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { edgeConfig } from '../src/config.js';
import { DEFAULT_TRUSTED_PROXIES, isTrustedProxy, trustedProxyList } from '../src/proxy.js';
import { createEdgeServer } from '../src/server.js';

const pattern = 'https://g-{gameId}.demotevi.space';
const files: Record<string, string> = {
  'index.html': '<!doctype html><title>Game</title>',
  'Build/game.wasm': 'wasm-bytes',
  'Build/game.wasm.br': 'br-bytes',
};

function fixtureStore() {
  const asset = vi.fn<GameStore['asset']>(async (key, head) => {
    const path = key.replace('games/abc/demo/', '');
    const body = files[path];
    if (!key.startsWith('games/abc/demo/') || body === undefined) return null;
    return { body: head ? null : new Response(body).body, size: Buffer.byteLength(body) };
  });
  const manifest = vi.fn<GameStore['manifest']>(async (key) => key === 'games/abc/demo/__manifest.json'
    ? { files: Object.keys(files), backendOrigins: ['https://scores.example'] }
    : null);
  return { asset, manifest };
}

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))));
});

async function startEdge(trustedProxies = DEFAULT_TRUSTED_PROXIES) {
  const store = fixtureStore();
  const handleGame = createGameHandler(store, {
    portalOrigin: 'https://play.demover.site',
    sdkUrl: 'https://play.demover.site/sdk/v1.js',
    gameOriginPattern: pattern,
  });
  const server = createEdgeServer({ handleGame, trustedProxies: trustedProxyList(trustedProxies) });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { store, port: (server.address() as AddressInfo).port };
}

function send(port: number, path: string, headers: Record<string, string>, method = 'GET') {
  return new Promise<{ status: number; headers: IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
    // Raw node:http keeps Content-Encoding bodies untouched and allows arbitrary Host headers.
    const req = httpRequest({ host: '127.0.0.1', port, path, method, headers, setHost: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });
}

const behindCaddy = { Host: 'g-abc.demotevi.space', 'X-Forwarded-Proto': 'https', 'X-Forwarded-Host': 'g-abc.demotevi.space' };

describe('game-edge behind a trusted proxy', () => {
  test('serves .wasm.br with wasm MIME, brotli encoding and immutable caching', async () => {
    const { port } = await startEdge();
    const response = await send(port, '/demo/Build/game.wasm.br', behindCaddy);
    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toBe('application/wasm');
    expect(response.headers['content-encoding']).toBe('br');
    expect(response.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(response.headers['content-length']).toBe('8');
    expect(response.body.toString()).toBe('br-bytes');
  });

  test('serves .wasm without a content encoding', async () => {
    const { port } = await startEdge();
    const response = await send(port, '/demo/Build/game.wasm', behindCaddy);
    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toBe('application/wasm');
    expect(response.headers['content-encoding']).toBeUndefined();
  });

  test('serves index.html with short caching and a CSP for the public origins', async () => {
    const { port } = await startEdge();
    for (const path of ['/demo/', '/demo/index.html']) {
      const response = await send(port, path, behindCaddy);
      expect(response.status).toBe(200);
      expect(response.headers['content-type']).toBe('text/html; charset=utf-8');
      expect(response.headers['cache-control']).toBe('public, max-age=60');
      expect(response.headers['x-content-type-options']).toBe('nosniff');
      const csp = String(response.headers['content-security-policy']);
      expect(csp).toContain('frame-ancestors https://play.demover.site');
      expect(csp).toContain("connect-src 'self' https://scores.example;");
      expect(csp).toContain("script-src 'self' https://play.demover.site/sdk/v1.js");
      expect(response.body.toString()).toBe(files['index.html']);
    }
    const head = await send(port, '/demo/', behindCaddy, 'HEAD');
    expect(head.status).toBe(200);
    expect(head.headers['content-length']).toBe(String(files['index.html']!.length));
  });

  test('uses Host when the proxy forwards only the scheme', async () => {
    const { port } = await startEdge();
    const response = await send(port, '/demo/', { Host: 'g-abc.demotevi.space', 'X-Forwarded-Proto': 'https' });
    expect(response.status).toBe(200);
  });

  test('prefers X-Forwarded-Host over an internal Host header', async () => {
    const { port } = await startEdge();
    const response = await send(port, '/demo/', { ...behindCaddy, Host: 'game-edge:8787' });
    expect(response.status).toBe(200);
  });

  test('rejects hosts outside the game origin pattern', async () => {
    const { port, store } = await startEdge();
    for (const [host, status] of [
      ['g-abc.demotevi.space.evil.com', 404],
      ['abc.demotevi.space', 404],
      ['g-abc.demotevi.space:8443', 404],
      // A label ending in a hyphen is not a valid hostname at all.
      ['g-.demotevi.space', 400],
    ] as const) {
      const response = await send(port, '/demo/', { ...behindCaddy, Host: host, 'X-Forwarded-Host': host });
      expect(response.status, host).toBe(status);
    }
    expect(store.manifest).not.toHaveBeenCalled();
  });

  test('rejects malformed forwarded values and absolute-form targets', async () => {
    const { port, store } = await startEdge();
    expect((await send(port, '/demo/', { ...behindCaddy, 'X-Forwarded-Proto': 'gopher' })).status).toBe(400);
    expect((await send(port, '/demo/', { ...behindCaddy, 'X-Forwarded-Host': 'evil.example/x' })).status).toBe(400);
    expect((await send(port, '/demo/', { ...behindCaddy, 'X-Forwarded-Host': 'user@g-abc.demotevi.space' })).status).toBe(400);
    expect((await send(port, 'https://g-abc.demotevi.space/demo/', { Host: 'evil.example', 'X-Forwarded-Proto': 'https' })).status).toBe(400);
    expect((await send(port, '//g-abc.demotevi.space/demo/', behindCaddy)).status).toBe(400);
    expect(store.manifest).not.toHaveBeenCalled();
  });

  test('answers health checks regardless of forwarding headers', async () => {
    const { port } = await startEdge('');
    const response = await send(port, '/health', { Host: '127.0.0.1' });
    expect(response.status).toBe(200);
    expect(response.body.toString()).toBe('ok');
  });
});

describe('game-edge with an untrusted peer', () => {
  test('ignores X-Forwarded-Proto and X-Forwarded-Host', async () => {
    // The test client connects from loopback, which this list does not trust.
    const { port, store } = await startEdge('10.0.0.0/8');
    const spoofed = await send(port, '/demo/Build/game.wasm.br', behindCaddy);
    expect(spoofed.status).toBe(404);
    const spoofedHost = await send(port, '/demo/', { ...behindCaddy, Host: 'internal.example' });
    expect(spoofedHost.status).toBe(404);
    expect(store.manifest).not.toHaveBeenCalled();
    expect(store.asset).not.toHaveBeenCalled();
  });

  test('an empty allowlist trusts no proxy', async () => {
    const { port } = await startEdge('');
    expect((await send(port, '/demo/', behindCaddy)).status).toBe(404);
  });
});

describe('trusted proxy list', () => {
  test('defaults to loopback and private ranges', () => {
    const list = trustedProxyList(DEFAULT_TRUSTED_PROXIES);
    for (const address of ['127.0.0.1', '::1', '::ffff:127.0.0.1', '10.1.2.3', '172.18.0.5', '::ffff:172.18.0.5', '192.168.1.10', 'fd00::5']) {
      expect(isTrustedProxy(list, address), address).toBe(true);
    }
    for (const address of ['8.8.8.8', '172.32.0.1', '100.64.0.1', '173.245.48.1', '2606:4700::1', '::ffff:8.8.8.8', '', undefined, 'not-an-ip']) {
      expect(isTrustedProxy(list, address), String(address)).toBe(false);
    }
  });

  test('accepts single addresses and CIDRs', () => {
    const list = trustedProxyList(' 203.0.113.7 , 2001:db8::/32 ');
    expect(isTrustedProxy(list, '203.0.113.7')).toBe(true);
    expect(isTrustedProxy(list, '203.0.113.8')).toBe(false);
    expect(isTrustedProxy(list, '2001:db8::1')).toBe(true);
  });

  test.each(['10.0.0.0/33', 'fc00::/129', '10.0.0.0/8/1', 'example.com', '10.0.0.0/x', '10.0.0/8', '10.0.0.0/-1'])(
    'rejects %s',
    (entry) => {
      expect(() => trustedProxyList(entry)).toThrow('GAME_EDGE_TRUSTED_PROXIES');
    },
  );
});

describe('edge configuration', () => {
  test('production binds all interfaces on 8787 and loads the SDK from the portal', () => {
    const config = edgeConfig({
      NODE_ENV: 'production',
      PORTAL_ORIGIN: 'https://play.demover.site',
      GAME_ORIGIN_PATTERN: pattern,
      GAME_PREVIEW_SECRET: 'x'.repeat(32),
    });
    expect(config.host).toBe('0.0.0.0');
    expect(config.port).toBe(8787);
    expect(config.sdkUrl).toBe('https://play.demover.site/sdk/v1.js');
    expect(isTrustedProxy(config.trustedProxies, '172.20.0.2')).toBe(true);
  });

  test('development stays on loopback and listens on the pattern port', () => {
    const config = edgeConfig({ NODE_ENV: 'development' });
    expect(config.host).toBe('127.0.0.1');
    expect(config.port).toBe(8787);
    expect(config.gameOriginPattern).toBe('http://g-{gameId}.games.localhost:8787');
    expect(config.sdkUrl).toBe('http://g-sample.games.localhost:8787/sdk.js');
    expect(config.previewSecret).toBeDefined();
  });

  test('host, port and proxy allowlist are configurable', () => {
    const config = edgeConfig({
      GAME_ORIGIN_PATTERN: pattern,
      GAME_EDGE_HOST: '::',
      GAME_EDGE_PORT: '9000',
      GAME_EDGE_TRUSTED_PROXIES: '172.30.0.0/16',
    });
    expect(config.host).toBe('::');
    expect(config.port).toBe(9000);
    expect(isTrustedProxy(config.trustedProxies, '172.30.1.1')).toBe(true);
    expect(isTrustedProxy(config.trustedProxies, '127.0.0.1')).toBe(false);
  });

  test('storage settings come from the shared S3 config used by the API and worker', () => {
    const env = {
      S3_ENDPOINT: 'http://rustfs:9000',
      S3_BUCKET: 'gp-builds',
      S3_REGION: 'eu-central-1',
      S3_FORCE_PATH_STYLE: 'false',
      S3_ACCESS_KEY_ID: 'edge-key',
      S3_SECRET_ACCESS_KEY: 'edge-secret',
    };
    const config = edgeConfig(env);
    const shared = storageConfig(env);
    expect(config.bucket).toBe('gp-builds');
    expect(config.storage).toEqual(shared.client);
    expect(config.storage).toMatchObject({ endpoint: 'http://rustfs:9000', region: 'eu-central-1', forcePathStyle: false });
  });

  test.each([
    [{ GAME_EDGE_PORT: '0' }, 'GAME_EDGE_PORT'],
    [{ GAME_EDGE_PORT: '65536' }, 'GAME_EDGE_PORT'],
    [{ GAME_EDGE_PORT: '80x' }, 'GAME_EDGE_PORT'],
    [{ GAME_EDGE_HOST: 'example.com' }, 'GAME_EDGE_HOST'],
    [{ GAME_EDGE_TRUSTED_PROXIES: 'any' }, 'GAME_EDGE_TRUSTED_PROXIES'],
    [{ GAME_ORIGIN_PATTERN: 'https://{gameId}.demotevi.space.evil.com/' }, 'GAME_ORIGIN_PATTERN'],
    [{ S3_ENDPOINT: 'ftp://rustfs:9000' }, 'S3_ENDPOINT'],
    [{ S3_BUCKET: 'Bad_Bucket' }, 'S3_BUCKET'],
  ])('rejects invalid settings %j', (env, message) => {
    expect(() => edgeConfig(env)).toThrow(message);
  });
});
