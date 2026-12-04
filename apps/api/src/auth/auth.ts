import { randomBytes, randomUUID } from 'node:crypto';
import { betterAuth, type BetterAuthOptions } from 'better-auth';
import { drizzleAdapter } from '@better-auth/drizzle-adapter';
import { authSchema, userRole } from '@gp/db/auth';
import type { FastifyInstance } from 'fastify';
import { smtpMail, type SendAuthMail } from './mail.js';

const localSecret = randomBytes(32).toString('base64url');

function credentials(prefix: string) {
  const clientId = process.env[`${prefix}_CLIENT_ID`];
  const clientSecret = process.env[`${prefix}_CLIENT_SECRET`];
  return clientId && clientSecret ? { clientId, clientSecret, requireEmailVerification: true } : undefined;
}

export interface AuthOverrides {
  mail?: SendAuthMail;
  socialProviders?: BetterAuthOptions['socialProviders'];
  portalOrigin?: string;
}

export function configureAuth(db: FastifyInstance['db'], overrides: AuthOverrides = {}) {
  const portalOrigin = overrides.portalOrigin ?? process.env.PORTAL_ORIGIN ?? 'http://localhost:3000';
  const portal = new URL(portalOrigin);
  const production = process.env.NODE_ENV === 'production';

  if (portal.origin !== portalOrigin || !['http:', 'https:'].includes(portal.protocol) || (production && portal.protocol !== 'https:')) {
    throw new Error('PORTAL_ORIGIN must be an exact portal origin and use HTTPS in production');
  }
  const secret = process.env.BETTER_AUTH_SECRET;
  if (production && (!secret || secret.length < 32)) throw new Error('Set BETTER_AUTH_SECRET for production');

  const mail = overrides.mail ?? smtpMail();
  const socialProviders = overrides.socialProviders ?? {
    google: credentials('GOOGLE'),
    discord: credentials('DISCORD'),
  };

  async function send(kind: 'verify' | 'reset', to: string, url: string) {
    const callback = new URL(url).searchParams.get('callbackURL');
    const locale = callback && new URL(callback, portal).pathname.startsWith('/vi/') ? 'vi' : 'en';
    await mail({ kind, to, url, locale });
  }

  const auth = betterAuth({
    appName: process.env.PORTAL_NAME ?? 'Kinetic Play',
    baseURL: portalOrigin,
    basePath: '/api/auth',
    secret: secret ?? localSecret,
    trustedOrigins: [portalOrigin],
    database: drizzleAdapter(db, { provider: 'pg', schema: authSchema, transaction: true }),
    socialProviders,
    account: { accountLinking: { enabled: false } },
    user: {
      additionalFields: {
        username: { type: 'string', input: false, required: false },
        level: { type: 'number', input: false, defaultValue: 1 },
        xp: { type: 'number', input: false, defaultValue: 0 },
        role: { type: [...userRole.enumValues], input: false, defaultValue: 'player' },
      },
    },
    databaseHooks: {
      user: {
        create: {
          async before(user) {
            const stem = user.name.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 22);
            return { data: { ...user, username: `${stem || 'player'}-${randomUUID().slice(0, 12)}` } };
          },
        },
      },
    },
    session: { cookieCache: { enabled: false } },
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 12,
      requireEmailVerification: true,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ user, url }) => send('reset', user.email, url),
    },
    emailVerification: {
      sendOnSignUp: true,
      sendOnSignIn: true,
      autoSignInAfterVerification: false,
      sendVerificationEmail: async ({ user, url }) => send('verify', user.email, url),
    },
    advanced: { useSecureCookies: portal.protocol === 'https:', ipAddress: { ipAddressHeaders: ['x-gp-client-ip'] } },
    rateLimit: { enabled: true },
  });
  return { auth, portalOrigin, providers: { google: Boolean(socialProviders.google), discord: Boolean(socialProviders.discord) } };
}

export type AuthInstance = ReturnType<typeof configureAuth>['auth'];
