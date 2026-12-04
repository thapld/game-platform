import { buildIdPattern, gameIdFromOrigin } from './origin.js';

export { buildIdPattern, gameIdPattern, gameOriginFor } from './origin.js';

export function resolveAsset(url: URL, gameOriginPattern: string) {
  const gameId = gameIdFromOrigin(gameOriginPattern, url);
  if (!gameId) return null;

  const [, buildId, ...segments] = url.pathname.split('/');
  if (!buildIdPattern.test(buildId ?? '')) return null;
  let parts: string[];
  try {
    parts = segments.map(decodeURIComponent);
  } catch {
    return null;
  }
  if (parts.length === 0 || (parts.length === 1 && parts[0] === '')) parts = ['index.html'];
  // Control characters are invalid object path segments.
  // eslint-disable-next-line no-control-regex
  if (parts.some((part) => !part || part === '.' || part === '..' || /[/\\\u0000-\u001f\u007f]/.test(part))) return null;
  const path = parts.join('/');
  if (path === '__manifest.json') return null;
  return { gameId, buildId, path, prefix: `games/${gameId}/${buildId}/` };
}

