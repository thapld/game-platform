import { assetHeaders, manifestSchema, validateHostingConfig, type HostingConfig } from './headers.js';

export { assetHeaders, manifestSchema, validateHostingConfig, type HostingConfig, type Manifest } from './headers.js';

import { gameOriginFor, resolveAsset } from './paths.js';
import { resolvePreview } from './preview.js';

export { gameOriginFor, resolveAsset } from './paths.js';

export interface GameStore {
  manifest(key: string): Promise<unknown>;
  asset(key: string, head: boolean): Promise<{ body: ReadableStream<Uint8Array> | null; size?: number } | null>;
}

export function createGameHandler(store: GameStore, config: HostingConfig & { gameOriginPattern: string; previewSecret?: string }) {
  validateHostingConfig(config);
  gameOriginFor(config.gameOriginPattern, 'sample');

  return async function handleGame(request: Request) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } });
    }
    const url = new URL(request.url);
    const previewRequest = url.pathname.startsWith('/_preview/');
    const asset = previewRequest
      ? await resolvePreview(url, config.gameOriginPattern, config.previewSecret)
      : resolveAsset(url, config.gameOriginPattern);
    if (!asset) return new Response(null, { status: 404 });

    const { prefix, path } = asset;
    const manifest = manifestSchema.safeParse(await store.manifest(`${prefix}__manifest.json`)).data;
    if (!manifest?.files.includes(path)) return new Response(null, { status: 404 });

    const object = await store.asset(prefix + path, request.method === 'HEAD');
    if (!object) return new Response(null, { status: 404 });

    const headers = assetHeaders(path, manifest, config);
    if (previewRequest) {
      headers.set('Cache-Control', 'private, no-store');
      headers.set('Referrer-Policy', 'no-referrer');
      headers.set('X-Robots-Tag', 'noindex, nofollow');
    }
    if (object.size !== undefined) headers.set('Content-Length', String(object.size));
    const init: ResponseInit & { encodeBody?: 'manual' } = headers.has('Content-Encoding')
      ? { headers, encodeBody: 'manual' }
      : { headers };
    return new Response(object.body, init);
  };
}

export { storageConfig, storageDefaults, type StorageConfig, type StorageEnv } from './storage.js';
