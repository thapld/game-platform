import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import { games } from '@gp/db/catalog';
import { sessions, users, userRole, type UserRole } from '@gp/db/auth';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { configureAuth } from './auth.js';
import { exportAccount } from './export.js';
import { createGameTokens } from './tokens.js';

const gameRequest = z.strictObject({ gameId: z.string().regex(/^[a-z0-9][a-z0-9-]{0,127}$/) });
const role = z.enum(userRole.enumValues);

function toHeaders(source: Record<string, string | string[] | undefined>) {
  const headers = new Headers();
  for (const [name, value] of Object.entries(source)) {
    if (typeof value === 'string') headers.set(name, value);
    else if (value) for (const item of value) headers.append(name, item);
  }
  return headers;
}

export function hasRole(user: { role: string } | null | undefined, allowed: readonly UserRole[]) {
  const value = role.safeParse(user?.role);
  return value.success && allowed.includes(value.data);
}

export function createPortalSession(auth: ReturnType<typeof configureAuth>['auth'], db: FastifyInstance['db']) {
  return async function getUser(input: FastifyRequest['headers']) {
    const headers = toHeaders(input);
    const current = await auth.api.getSession({ headers, query: { disableCookieCache: true, disableRefresh: true } });
    const user = current?.user;
    if (!user?.emailVerified || !user.username || !hasRole(user, userRole.enumValues)) return null;
    const [active] = await db.select({ id: users.id }).from(users).where(and(eq(users.id, user.id), isNull(users.deletedAt)));
    if (!active) return null;
    return {
      id: user.id, username: user.username, name: user.name, email: user.email,
      role: user.role, level: user.level, xp: user.xp,
    };
  }
}

export async function authRoutes(app: FastifyInstance, { auth, portalOrigin, providers }: ReturnType<typeof configureAuth>) {
  const tokens = createGameTokens(portalOrigin);
  const noStore = 'private, no-store';

  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_request, body, done) => done(null, body));

  app.route({
    method: ['GET', 'POST'],
    url: '/api/auth/*',
    async handler(request, reply) {
      const headers = toHeaders(request.headers);
      headers.delete('content-length');
      headers.set('x-gp-client-ip', request.ip);
      const body = request.method === 'POST' && request.body !== undefined
        ? typeof request.body === 'string' ? request.body : JSON.stringify(request.body) : undefined;
      const response = await auth.handler(new Request(new URL(request.url, portalOrigin), { method: request.method, headers, body }));
      for (const [name, value] of response.headers) {
        if (name !== 'set-cookie' && name !== 'content-length') reply.header(name, value);
      }
      const cookies = response.headers.getSetCookie();
      if (cookies.length) reply.header('set-cookie', cookies);
      reply.header('cache-control', noStore).code(response.status);
      return reply.send(response.body ? Buffer.from(await response.arrayBuffer()) : undefined);
    },
  });

  app.get('/api/player-auth/providers', async (_request, reply) => reply.header('cache-control', noStore).send(providers));

  app.get('/api/player-auth/session', async (request, reply) => {
    reply.header('cache-control', noStore);
    return { user: await app.portalUser(request.headers) };
  });

  app.get('/api/player-auth/export', async (request, reply) => {
    reply.header('cache-control', noStore);
    const user = await app.portalUser(request.headers);
    if (!user) return reply.code(401).send({ error: 'Sign in required' });
    const data = await exportAccount(app.db, user.id);
    if (!data) return reply.code(401).send({ error: 'Sign in required' });
    return reply.header('content-disposition', 'attachment; filename="kinetic-play-account.json"').send(data);
  });

  app.post('/api/player-auth/delete', async (request, reply) => {
    reply.header('cache-control', noStore);
    if (request.headers.origin !== portalOrigin) return reply.code(403).send({ error: 'Invalid origin' });
    const user = await app.portalUser(request.headers);
    if (!user) return reply.code(401).send({ error: 'Sign in required' });
    if (!z.strictObject({ confirm: z.literal(true) }).safeParse(request.body).success) {
      return reply.code(400).send({ error: 'Confirm account deletion' });
    }
    await app.db.transaction(async (tx) => {
      await tx.update(users).set({ deletedAt: new Date() }).where(and(eq(users.id, user.id), isNull(users.deletedAt)));
      await tx.delete(sessions).where(eq(sessions.userId, user.id));
    });
    return reply.code(204).send();
  });

  app.post('/api/player-auth/game-token', async (request, reply) => {
    reply.header('cache-control', noStore);
    if (request.headers.origin !== portalOrigin) return reply.code(403).send({ error: 'Invalid origin' });
    const user = await app.portalUser(request.headers);
    if (!user) return reply.code(401).send({ error: 'Sign in required' });
    const parsed = gameRequest.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid game' });
    const [game] = await app.db.select({ id: games.id }).from(games)
      .where(and(eq(games.id, parsed.data.gameId), eq(games.status, 'published'), isNotNull(games.liveBuildId))).limit(1);
    if (!game) return reply.code(404).send({ error: 'Game not available' });
    return { token: await tokens.issue(user.id, game.id) };
  });

  app.get('/.well-known/jwks.json', async (_request, reply) => reply.header('cache-control', 'public, max-age=300').send(await tokens.jwks()));
}
