/**
 * Refuses demo fixture seeding in production unless GP_SEED_FIXTURES=true is explicitly set,
 * and allows disabling fixture seeding in non-production with GP_SEED_FIXTURES=false.
 */
export function assertFixtureSeedAllowed(env: NodeJS.ProcessEnv = process.env): void {
  if (env.GP_SEED_FIXTURES === 'false') {
    throw new Error('Fixture seeding is disabled because GP_SEED_FIXTURES=false.');
  }
  if (env.NODE_ENV === 'production' && env.GP_SEED_FIXTURES !== 'true') {
    throw new Error(
      'Refusing to seed demo fixtures when NODE_ENV=production. Set GP_SEED_FIXTURES=true to override.',
    );
  }
}
