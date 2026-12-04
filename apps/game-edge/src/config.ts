import { gameOriginPatternFrom, parseGameOriginPattern, portalOriginFrom, sdkUrlFrom, validateHostingConfig } from '@gp/hosting';
import { developmentPreviewSecret } from '@gp/hosting/preview';
import { isIP } from 'node:net';
import { DEFAULT_TRUSTED_PROXIES, trustedProxyList } from './proxy.js';

const defaultPort = 8787;

function port(value: string) {
  const parsed = Number(value);
  if (!/^\d{1,5}$/.test(value) || parsed < 1 || parsed > 65_535) throw new Error('GAME_EDGE_PORT must be a TCP port from 1 to 65535');
  return parsed;
}

function host(value: string) {
  if (value !== 'localhost' && !isIP(value)) throw new Error('GAME_EDGE_HOST must be an IP address or localhost');
  return value;
}

export function edgeConfig(env: NodeJS.ProcessEnv = process.env) {
  const production = env.NODE_ENV === 'production';
  const gameOriginPattern = gameOriginPatternFrom(env);
  const patternPort = parseGameOriginPattern(gameOriginPattern).port;
  const { portalOrigin, sdkUrl } = validateHostingConfig({ portalOrigin: portalOriginFrom(env), sdkUrl: sdkUrlFrom(env) });
  return {
    portalOrigin,
    gameOriginPattern,
    previewSecret: env.GAME_PREVIEW_SECRET ?? (production ? undefined : developmentPreviewSecret),
    sdkUrl,
    // Production listens on all interfaces behind Caddy; development stays on loopback.
    host: host(env.GAME_EDGE_HOST ?? (production ? '0.0.0.0' : '127.0.0.1')),
    // Behind a proxy the public game origin has no port, so the listener port is configured separately.
    port: port(env.GAME_EDGE_PORT ?? (patternPort || String(defaultPort))),
    trustedProxies: trustedProxyList(env.GAME_EDGE_TRUSTED_PROXIES ?? DEFAULT_TRUSTED_PROXIES),
    bucket: env.S3_BUCKET ?? 'game-builds',
    endpoint: env.S3_ENDPOINT ?? 'http://127.0.0.1:9000',
    accessKeyId: env.S3_ACCESS_KEY_ID ?? 'gp_local',
    secretAccessKey: env.S3_SECRET_ACCESS_KEY ?? 'gp_local_dev',
  };
}

export type EdgeConfig = ReturnType<typeof edgeConfig>;
