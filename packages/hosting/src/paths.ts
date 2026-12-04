export const gameIdPattern = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
export const buildIdPattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;

export function gameOriginFor(pattern: string, gameId: string) {
  if (!gameIdPattern.test(gameId) || !/^https?:\/\/\{gameId\}\.[^{}]+$/.test(pattern)) {
    throw new Error('Invalid game ID or GAME_ORIGIN_PATTERN');
  }
  const origin = pattern.replace('{gameId}', gameId);
  if (new URL(origin).origin !== origin) throw new Error('Expected a canonical game origin');
  return origin;
}

export function resolveAsset(url: URL, gameOriginPattern: string) {
  const gameId = url.hostname.split('.')[0];
  if (!gameIdPattern.test(gameId) || gameOriginFor(gameOriginPattern, gameId) !== url.origin) return null;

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

