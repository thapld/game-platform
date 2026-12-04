import { buildIdPattern, gameIdPattern, gameOriginFor, resolveAsset } from './paths.js';

export const developmentPreviewSecret = 'local-development-preview-key-not-for-deployment';
const expiresInMs = 15 * 60_000;
const encode = new TextEncoder();

function previewOrigin(pattern: string, buildId: string) {
  return gameOriginFor(pattern, `qa-${buildId.toLowerCase()}`);
}

function key(secret: string, usage: KeyUsage) {
  return crypto.subtle.importKey('raw', encode.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [usage]);
}

function scope(gameId: string, buildId: string, expires: number) {
  return encode.encode(`preview-v1:${gameId}:${buildId}:${expires}`);
}

function validBuild(gameId: string, buildId: string) {
  return gameIdPattern.test(gameId) && buildIdPattern.test(buildId) && gameIdPattern.test(`qa-${buildId.toLowerCase()}`);
}

export async function signPreviewUrl({ gameId, buildId, gameOriginPattern, secret, now = Date.now() }: {
  gameId: string; buildId: string; gameOriginPattern: string; secret: string; now?: number;
}) {
  if (!validBuild(gameId, buildId) || secret.length < 32) throw new Error('Invalid preview signing configuration');
  const expires = now + expiresInMs;
  const signature = await crypto.subtle.sign('HMAC', await key(secret, 'sign'), scope(gameId, buildId, expires));
  const tag = btoa(String.fromCharCode(...new Uint8Array(signature))).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
  return `${previewOrigin(gameOriginPattern, buildId)}/_preview/${gameId}/${buildId}/${expires}.${tag}/index.html`;
}

export async function resolvePreview(url: URL, gameOriginPattern: string, secret: string | undefined) {
  if (!secret || secret.length < 32) return null;
  const [, marker, gameId, buildId, capability, ...assetSegments] = url.pathname.split('/');
  if (marker !== '_preview' || !gameId || !buildId || !validBuild(gameId, buildId)) return null;
  if (url.origin !== previewOrigin(gameOriginPattern, buildId)) return null;

  const parsed = /^(\d{13})\.([A-Za-z0-9_-]{43})$/.exec(capability ?? '');
  if (!parsed) return null;
  const expires = Number(parsed[1]);
  if (Date.now() >= expires) return null;

  const bytes = Uint8Array.from(atob(parsed[2].replaceAll('-', '+').replaceAll('_', '/') + '='), (character) => character.charCodeAt(0));
  if (!await crypto.subtle.verify('HMAC', await key(secret, 'verify'), bytes, scope(gameId, buildId, expires))) return null;
  const liveOrigin = gameOriginFor(gameOriginPattern, gameId);
  const asset = resolveAsset(new URL(`/${buildId}/${assetSegments.join('/')}`, liveOrigin), gameOriginPattern);
  return asset ? { ...asset, prefix: `previews/${gameId}/${buildId}/` } : null;
}
