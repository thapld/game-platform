import { connectDatabase, databaseUrl } from '@gp/db';
import Fastify from 'fastify';
import { authRoutes, createPortalSession } from './auth/routes.js';
import { configureAuth, type AuthOverrides } from './auth/auth.js';
import { catalogRoutes } from './catalog/routes.js';
import { dataRoutes } from './data/routes.js';
import { eventsRoutes } from './events/routes.js';
import { leaderboardRoutes } from './leaderboard/routes.js';
import { playerRoutes } from './player/routes.js';
import { qaRoutes } from './qa/routes.js';
import { studioRoutes } from './studio/routes.js';

declare module 'fastify' {
  interface FastifyInstance {
    db: ReturnType<typeof connectDatabase>['db'];
    portalUser: ReturnType<typeof createPortalSession>;
    portalOrigin: string;
  }
}

export function resolveTrustProxy(raw = process.env.AUTH_TRUSTED_PROXIES): boolean | string[] {
  const trimmed = raw?.trim();
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  const list = trimmed?.split(',').map((item) => item.trim()).filter(Boolean);
  if (list?.length) return list;
  // Default to trusting loopback and private/Docker proxy hops so X-Forwarded-For is honored behind Next.js/Caddy.
  return ['loopback', 'uniquelocal'];
}

export function buildApp({ auth }: { auth?: AuthOverrides } = {}) {
  const app = Fastify({
    trustProxy: resolveTrustProxy(),
    logger: process.env.NODE_ENV === 'production' ? {
      redact: ['req.headers.authorization', 'req.headers.cookie', 'res.headers.set-cookie', '*.password'],
      serializers: {
        req(request) {
          return { method: request.method, path: request.url?.split('?')[0] };
        },
      },
    } : false,
  });
  const { db, close } = connectDatabase(databaseUrl());

  const authConfig = configureAuth(db, auth);
  app.decorate('db', db);
  app.decorate('portalUser', createPortalSession(authConfig.auth, db));
  app.decorate('portalOrigin', authConfig.portalOrigin);
  app.addHook('onClose', close);
  for (const path of ['/health', '/api/health']) {
    app.get(path, async () => ({ status: 'ok' }));
  }
  void app.register(catalogRoutes);
  void app.register(authRoutes, authConfig);
  void app.register(studioRoutes);
  void app.register(qaRoutes);
  void app.register(playerRoutes);
  void app.register(dataRoutes);
  void app.register(leaderboardRoutes);
  void app.register(eventsRoutes);
  return app;
}
