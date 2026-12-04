// Single source of truth for game origins (D19, D20): `<scheme>://<prefix>{gameId}<suffix>[:port]`,
// e.g. `https://g-{gameId}.demotevi.space` or `http://g-{gameId}.games.localhost:8787`.
export const gameIdPattern = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
export const buildIdPattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;

export const DEFAULT_GAME_ORIGIN_PATTERN = 'http://g-{gameId}.games.localhost:8787';
export const DEFAULT_PORTAL_ORIGIN = 'http://localhost:3000';
/** Path of the browser SDK on the portal origin (D19). */
export const PORTAL_SDK_PATH = '/sdk/v1.js';

export type GameOriginPattern = {
  protocol: 'http:' | 'https:';
  /** Characters of the first host label before the game ID. */
  prefix: string;
  /** Everything after the game ID up to the port, starting in the same label. */
  suffix: string;
  /** Explicit non-default port, or '' */
  port: string;
};

type Env = Readonly<Record<string, string | undefined>>;

const label = '[a-z0-9](?:[a-z0-9-]*[a-z0-9])?';
const patternShape = new RegExp(
  `^(https?)://((?:[a-z0-9][a-z0-9-]*)?)\\{gameId\\}((?:[a-z0-9-]*[a-z0-9])?(?:\\.${label})+)(?::(\\d{1,5}))?$`,
);

function invalidPattern(): never {
  throw new Error('Invalid GAME_ORIGIN_PATTERN: expected <http|https>://<prefix>{gameId}<suffix>[:port] in lowercase ASCII');
}

function buildOrigin({ protocol, prefix, suffix, port }: GameOriginPattern, gameId: string) {
  const host = prefix + gameId + suffix;
  if (host.split('.').some((part) => part.length > 63) || host.length > 253) return null;
  return `${protocol}//${host}${port ? `:${port}` : ''}`;
}

function canonical(origin: string) {
  try {
    return new URL(origin).origin === origin;
  } catch {
    return false;
  }
}

export function parseGameOriginPattern(pattern: string): GameOriginPattern {
  const match = patternShape.exec(pattern);
  if (!match) invalidPattern();
  const parsed: GameOriginPattern = {
    protocol: `${match[1]}:` as GameOriginPattern['protocol'],
    prefix: match[2] ?? '',
    suffix: match[3] ?? '',
    port: match[4] ?? '',
  };
  // Rejects default ports written explicitly, ports above 65535 and leading zeros.
  const sample = buildOrigin(parsed, 'sample');
  if (!sample || !canonical(sample)) invalidPattern();
  return parsed;
}

export function gameOriginFor(pattern: string, gameId: string) {
  const parsed = parseGameOriginPattern(pattern);
  const origin = gameIdPattern.test(gameId) ? buildOrigin(parsed, gameId) : null;
  if (!origin || !canonical(origin)) throw new Error('Invalid game ID for GAME_ORIGIN_PATTERN');
  return origin;
}

/**
 * Returns the game ID served by `origin`, or null when the origin does not belong to the pattern.
 * Strings must be canonical origins (lowercase, no path, no default port); URLs are compared by origin.
 */
export function gameIdFromOrigin(pattern: string, origin: string | URL): string | null {
  const parsed = parseGameOriginPattern(pattern);
  let url: URL;
  if (typeof origin === 'string') {
    if (!canonical(origin)) return null;
    url = new URL(origin);
  } else {
    url = origin;
  }
  const { hostname } = url;
  if (url.protocol !== parsed.protocol || url.port !== parsed.port) return null;
  if (hostname.length <= parsed.prefix.length + parsed.suffix.length
      || !hostname.startsWith(parsed.prefix) || !hostname.endsWith(parsed.suffix)) return null;
  const gameId = hostname.slice(parsed.prefix.length, hostname.length - parsed.suffix.length);
  if (!gameIdPattern.test(gameId) || buildOrigin(parsed, gameId) !== url.origin) return null;
  return gameId;
}

export function isGameOrigin(pattern: string, origin: string | URL) {
  return gameIdFromOrigin(pattern, origin) !== null;
}

export function gameOriginPatternFrom(env: Env) {
  const pattern = env.GAME_ORIGIN_PATTERN ?? DEFAULT_GAME_ORIGIN_PATTERN;
  parseGameOriginPattern(pattern);
  return pattern;
}

export function portalOriginFrom(env: Env) {
  return env.PORTAL_ORIGIN ?? DEFAULT_PORTAL_ORIGIN;
}

/**
 * SDK script URL that game builds must load. Production defaults to the portal-hosted copy
 * (`${PORTAL_ORIGIN}/sdk/v1.js`); development keeps the game-edge copy on the sample game origin.
 */
export function sdkUrlFrom(env: Env) {
  if (env.SDK_URL !== undefined) return env.SDK_URL;
  if (env.NODE_ENV === 'production') return new URL(PORTAL_SDK_PATH, portalOriginFrom(env)).href;
  return `${gameOriginFor(gameOriginPatternFrom(env), 'sample')}/sdk.js`;
}
