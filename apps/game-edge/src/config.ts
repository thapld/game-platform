import { gameOriginFor } from '@gp/hosting';
import { developmentPreviewSecret } from '@gp/hosting/preview';

export function devConfig(env = process.env) {
  const gameOriginPattern = env.GAME_ORIGIN_PATTERN ?? 'http://{gameId}.games.localhost:8787';
  const sampleOrigin = gameOriginFor(gameOriginPattern, 'sample');
  return {
    portalOrigin: env.PORTAL_ORIGIN ?? 'http://localhost:3000',
    apiOrigin: env.API_ORIGIN ?? 'http://localhost:4000',
    gameOriginPattern,
    previewSecret: env.GAME_PREVIEW_SECRET ?? (env.NODE_ENV === 'production' ? undefined : developmentPreviewSecret),
    sdkUrl: env.SDK_URL ?? `${sampleOrigin}/sdk.js`,
    port: Number(new URL(sampleOrigin).port || 80),
    bucket: env.S3_BUCKET ?? 'game-builds',
    endpoint: env.S3_ENDPOINT ?? 'http://127.0.0.1:9000',
    accessKeyId: env.S3_ACCESS_KEY_ID ?? 'gp_local',
    secretAccessKey: env.S3_SECRET_ACCESS_KEY ?? 'gp_local_dev',
  };
}
