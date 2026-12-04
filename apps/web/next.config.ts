import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import createNextIntlPlugin from 'next-intl/plugin';

const envFile = resolve('../../.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const standalone = process.env.GP_STANDALONE === '1';
const api = new URL(process.env.API_ORIGIN ?? 'http://localhost:4000').origin;

// Rewritten /api requests are proxied with a clone of the body capped at 10 MB by default, and the
// rest is silently dropped. Allow the API's build upload limit (MAX_BUILD_MB, default 30) plus 1 MB
// for multipart framing so studio uploads arrive whole. A cover can be up to 8 MB.
const maxBuildMb = Number(process.env.MAX_BUILD_MB ?? 30);
if (!Number.isSafeInteger(maxBuildMb) || maxBuildMb < 1 || maxBuildMb > 200) {
  throw new Error('MAX_BUILD_MB must be an integer from 1 to 200');
}
const proxyClientMaxBodySize = Math.max(maxBuildMb + 1, 9) * 1024 * 1024;

export default createNextIntlPlugin()({
  ...(standalone && { output: 'standalone', outputFileTracingRoot: resolve('../..') }),
  images: { formats: ['image/avif', 'image/webp'], qualities: [60, 75] },
  devIndicators: false,
  agentRules: false,
  experimental: { agentUpgrade: false, ...(!standalone && { proxyClientMaxBodySize }) },
  async headers() {
    // public/sdk/v1.js is rebuilt on every deploy under a stable URL, so caches revalidate quickly.
    return [{
      source: '/sdk/:file*',
      headers: [
        { key: 'Cache-Control', value: 'public, max-age=300, must-revalidate' },
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'Cross-Origin-Resource-Policy', value: 'cross-origin' },
      ],
    }];
  },
  async rewrites() {
    if (standalone) return [];
    return [
      { source: '/api/auth/:path*', destination: `${api}/api/auth/:path*` },
      { source: '/api/player-auth/:path*', destination: `${api}/api/player-auth/:path*` },
      { source: '/api/studio/:path*', destination: `${api}/api/studio/:path*` },
      { source: '/api/catalog/:path*', destination: `${api}/api/catalog/:path*` },
      { source: '/api/covers/:path*', destination: `${api}/api/covers/:path*` },
      { source: '/api/qa/:path*', destination: `${api}/api/qa/:path*` },
      { source: '/api/player/:path*', destination: `${api}/api/player/:path*` },
      { source: '/api/data/:path*', destination: `${api}/api/data/:path*` },
      { source: '/api/leaderboard/:path*', destination: `${api}/api/leaderboard/:path*` },
      { source: '/api/events', destination: `${api}/api/events` },
      { source: '/api/events/:path*', destination: `${api}/api/events/:path*` },
      { source: '/api/admin/:path*', destination: `${api}/api/admin/:path*` },
      { source: '/.well-known/jwks.json', destination: `${api}/.well-known/jwks.json` },
    ];
  },
});
