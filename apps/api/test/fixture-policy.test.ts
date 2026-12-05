import { DeleteObjectsCommand, ListObjectsV2Command, type S3Client } from '@aws-sdk/client-s3';
import { connectDatabase, databaseUrl } from '@gp/db';
import { categories, games } from '@gp/db/catalog';
import { builds, studios } from '@gp/db/studio';
import { eq, inArray } from 'drizzle-orm';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { afterAll, afterEach, describe, expect, test } from 'vitest';
import { bootstrapCategories } from '../src/catalog/bootstrap-categories.js';
import { defaultCategories } from '../src/catalog/categories.js';
import { fixtureGames } from '../src/catalog/fixtures.js';
import {
  FIXTURE_GAMES,
  FIXTURE_S3_KEYS,
  FIXTURE_S3_PREFIX,
  FIXTURE_STUDIO_ID,
  purgeFixtures,
} from '../src/catalog/purge-fixtures.js';
import { assertFixtureSeedAllowed } from '../src/catalog/seed-guard.js';

function createMemoryS3(initialKeys: string[], options: { truncated?: boolean } = {}) {
  const keys = new Set(initialKeys);
  const deletedBatches: string[][] = [];

  const client: Pick<S3Client, 'send'> = {
    async send(command: unknown) {
      if (command instanceof ListObjectsV2Command) {
        const prefix = command.input.Prefix ?? '';
        const matching = [...keys].filter((k) => k.startsWith(prefix)).sort();
        return {
          Contents: matching.map((Key) => ({ Key })),
          IsTruncated: options.truncated ?? false,
        } as never;
      }
      if (command instanceof DeleteObjectsCommand) {
        const toDelete = (command.input.Delete?.Objects ?? [])
          .map((obj) => obj.Key)
          .filter((k): k is string => Boolean(k));
        deletedBatches.push(toDelete);
        for (const key of toDelete) {
          keys.delete(key);
        }
        return { Deleted: toDelete.map((Key) => ({ Key })) } as never;
      }
      throw new Error(`Unexpected S3 command: ${String(command)}`);
    },
  };

  return { client, keys, deletedBatches };
}

describe('seed-guard', () => {
  test('refuses NODE_ENV=production when GP_SEED_FIXTURES is unset or not true', () => {
    expect(() => assertFixtureSeedAllowed({ NODE_ENV: 'production' })).toThrow(/GP_SEED_FIXTURES=true/);
    expect(() => assertFixtureSeedAllowed({ NODE_ENV: 'production', GP_SEED_FIXTURES: 'false' })).toThrow(
      /GP_SEED_FIXTURES/,
    );
    expect(() => assertFixtureSeedAllowed({ NODE_ENV: 'production', GP_SEED_FIXTURES: '1' })).toThrow(
      /GP_SEED_FIXTURES=true/,
    );
  });

  test('allows NODE_ENV=production only when GP_SEED_FIXTURES=true', () => {
    expect(() => assertFixtureSeedAllowed({ NODE_ENV: 'production', GP_SEED_FIXTURES: 'true' })).not.toThrow();
  });

  test('allows non-production by default unless GP_SEED_FIXTURES=false', () => {
    expect(() => assertFixtureSeedAllowed({ NODE_ENV: 'development' })).not.toThrow();
    expect(() => assertFixtureSeedAllowed({ NODE_ENV: 'test' })).not.toThrow();
    expect(() => assertFixtureSeedAllowed({})).not.toThrow();
    expect(() => assertFixtureSeedAllowed({ NODE_ENV: 'development', GP_SEED_FIXTURES: 'false' })).toThrow(
      /GP_SEED_FIXTURES=false/,
    );
  });

  test('spawning src/catalog/seed.ts in NODE_ENV=production exits non-zero without touching DB', () => {
    const seedPath = resolve(import.meta.dirname, '../src/catalog/seed.ts');
    const tsxBin = resolve(import.meta.dirname, '../node_modules/.bin/tsx');
    const result = spawnSync(tsxBin, [seedPath], {
      env: {
        ...process.env,
        NODE_ENV: 'production',
        GP_SEED_FIXTURES: '',
        DATABASE_URL: 'postgres://invalid:invalid@127.0.0.1:1/unreachable',
      },
      encoding: 'utf8',
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('GP_SEED_FIXTURES=true');
  });
});

describe('bootstrapCategories and purgeFixtures', () => {
  const { db, close } = connectDatabase(databaseUrl());
  const testRunId = crypto.randomUUID().slice(0, 8);
  const realStudioId = `real-studio-${testRunId}`;
  const realGameId = `real-game-${testRunId}`;
  const tempIdsToCleanup: { games: string[]; studios: string[] } = { games: [], studios: [] };

  async function seedTestFixtures() {
    await bootstrapCategories(db);
    await db
      .insert(studios)
      .values({
        id: FIXTURE_STUDIO_ID,
        name: 'Studio Kinetic',
        refCode: FIXTURE_STUDIO_ID,
        status: 'approved',
      })
      .onConflictDoNothing();
    await db.insert(games).values(fixtureGames).onConflictDoNothing();
    await db
      .insert(builds)
      .values({
        id: `demo-build-${testRunId}`,
        gameId: 'sample',
        version: '1.0.0',
        size: 1024,
        status: 'approved',
      })
      .onConflictDoNothing();
  }

  afterEach(async () => {
    if (tempIdsToCleanup.games.length > 0) {
      await db.delete(games).where(inArray(games.id, tempIdsToCleanup.games.splice(0)));
    }
    if (tempIdsToCleanup.studios.length > 0) {
      await db.delete(studios).where(inArray(studios.id, tempIdsToCleanup.studios.splice(0)));
    }
    await db.delete(games).where(eq(games.studioId, FIXTURE_STUDIO_ID));
    await db.delete(studios).where(eq(studios.id, FIXTURE_STUDIO_ID));
  });

  afterAll(async () => {
    await close();
  });

  test('bootstrapCategories inserts the 7 canonical categories idempotently with 0 studios or games', async () => {
    await db.delete(games).where(eq(games.studioId, FIXTURE_STUDIO_ID));
    await db.delete(studios).where(eq(studios.id, FIXTURE_STUDIO_ID));

    await bootstrapCategories(db);
    await bootstrapCategories(db);

    const rows = await db
      .select({ id: categories.id })
      .from(categories)
      .where(inArray(categories.id, defaultCategories.map((c) => c.id)));
    expect(rows).toHaveLength(7);

    const fixtureStudioRows = await db.select({ id: studios.id }).from(studios).where(eq(studios.id, FIXTURE_STUDIO_ID));
    const fixtureGameRows = await db.select({ id: games.id }).from(games).where(eq(games.studioId, FIXTURE_STUDIO_ID));
    expect(fixtureStudioRows).toHaveLength(0);
    expect(fixtureGameRows).toHaveLength(0);
  });

  test('purgeFixtures dry-run reports exact targets without mutating DB or S3', async () => {
    await seedTestFixtures();
    const s3 = createMemoryS3([...FIXTURE_S3_KEYS, 'games/real-game/v1/index.html']);

    const report = await purgeFixtures({ db, s3: s3.client, bucket: 'test-bucket', execute: false });

    expect(report.mode).toBe('dry-run');
    expect(report.matchedGames).toHaveLength(FIXTURE_GAMES.length);
    expect(report.matchedStudio).toEqual({
      id: FIXTURE_STUDIO_ID,
      name: 'Studio Kinetic',
      refCode: FIXTURE_STUDIO_ID,
    });
    expect(report.cascadeCounts.builds).toBeGreaterThanOrEqual(1);
    expect(report.matchedS3Keys).toEqual([...FIXTURE_S3_KEYS].sort());
    expect(report.preservedCategoryCount).toBeGreaterThanOrEqual(7);
    expect(report.deletedGamesCount).toBe(0);
    expect(report.deletedStudioCount).toBe(0);
    expect(report.deletedS3Count).toBe(0);

    expect(s3.deletedBatches).toHaveLength(0);
    expect(s3.keys.size).toBe(5);
    const remainingGames = await db.select({ id: games.id }).from(games).where(eq(games.studioId, FIXTURE_STUDIO_ID));
    expect(remainingGames).toHaveLength(FIXTURE_GAMES.length);
  });

  test('purgeFixtures --execute deletes only fixture rows and 4 S3 keys, preserves categories and real data, and is idempotent', async () => {
    await seedTestFixtures();
    tempIdsToCleanup.studios.push(realStudioId);
    tempIdsToCleanup.games.push(realGameId);
    await db.insert(studios).values({
      id: realStudioId,
      name: 'Real Studio',
      refCode: realStudioId,
      status: 'approved',
    });
    await db.insert(games).values({
      id: realGameId,
      slug: realGameId,
      title: { en: 'Real Game', vi: 'Real Game' },
      description: { en: 'Real', vi: 'Real' },
      categoryId: 'action',
      coverUrl: '',
      studioId: realStudioId,
      studioName: 'Real Studio',
      status: 'published',
    });

    const s3 = createMemoryS3([...FIXTURE_S3_KEYS, `games/${realGameId}/v1/index.html`]);

    const first = await purgeFixtures({ db, s3: s3.client, bucket: 'test-bucket', execute: true });
    expect(first.mode).toBe('execute');
    expect(first.deletedGamesCount).toBe(FIXTURE_GAMES.length);
    expect(first.deletedStudioCount).toBe(1);
    expect(first.deletedS3Count).toBe(4);
    expect(first.preservedCategoryCount).toBeGreaterThanOrEqual(7);

    // Real data and non-fixture S3 keys remain untouched.
    const realStudio = await db.select({ id: studios.id }).from(studios).where(eq(studios.id, realStudioId));
    const realGame = await db.select({ id: games.id }).from(games).where(eq(games.id, realGameId));
    expect(realStudio).toHaveLength(1);
    expect(realGame).toHaveLength(1);
    expect([...s3.keys]).toEqual([`games/${realGameId}/v1/index.html`]);

    // Re-running is idempotent.
    const second = await purgeFixtures({ db, s3: s3.client, bucket: 'test-bucket', execute: true });
    expect(second.deletedGamesCount).toBe(0);
    expect(second.deletedStudioCount).toBe(0);
    expect(second.deletedS3Count).toBe(0);
    expect(second.preservedCategoryCount).toBeGreaterThanOrEqual(7);
  });

  test('purgeFixtures aborts if a non-fixture studio owns a fixture slug', async () => {
    await bootstrapCategories(db);
    tempIdsToCleanup.studios.push(realStudioId);
    tempIdsToCleanup.games.push(`collision-${testRunId}`);
    await db.insert(studios).values({
      id: realStudioId,
      name: 'Real Studio',
      refCode: realStudioId,
      status: 'approved',
    });
    await db.insert(games).values({
      id: `collision-${testRunId}`,
      slug: 'neon-drift-2099',
      title: { en: 'Collision', vi: 'Collision' },
      description: { en: 'Collision', vi: 'Collision' },
      categoryId: 'racing',
      coverUrl: '',
      studioId: realStudioId,
      studioName: 'Real Studio',
      status: 'draft',
    });

    const s3 = createMemoryS3([...FIXTURE_S3_KEYS]);
    await expect(purgeFixtures({ db, s3: s3.client, bucket: 'test-bucket', execute: true })).rejects.toThrow(
      /Safety abort.*non-fixture studio/,
    );
    expect(s3.deletedBatches).toHaveLength(0);
  });

  test('purgeFixtures aborts if kinetic-fixture owns an unexpected game', async () => {
    await bootstrapCategories(db);
    tempIdsToCleanup.games.push(`extra-${testRunId}`);
    await db
      .insert(studios)
      .values({ id: FIXTURE_STUDIO_ID, name: 'Studio Kinetic', refCode: FIXTURE_STUDIO_ID, status: 'approved' })
      .onConflictDoNothing();
    await db.insert(games).values({
      id: `extra-${testRunId}`,
      slug: `extra-${testRunId}`,
      title: { en: 'Extra', vi: 'Extra' },
      description: { en: 'Extra', vi: 'Extra' },
      categoryId: 'action',
      coverUrl: '',
      studioId: FIXTURE_STUDIO_ID,
      studioName: 'Studio Kinetic',
      status: 'draft',
    });

    const s3 = createMemoryS3([...FIXTURE_S3_KEYS]);
    await expect(purgeFixtures({ db, s3: s3.client, bucket: 'test-bucket', execute: true })).rejects.toThrow(
      /Safety abort.*outside the fixture allowlist/,
    );
    expect(s3.deletedBatches).toHaveLength(0);
  });

  test('purgeFixtures aborts on unexpected S3 keys or truncated S3 listing', async () => {
    await seedTestFixtures();

    const extraS3 = createMemoryS3([...FIXTURE_S3_KEYS, `${FIXTURE_S3_PREFIX}unexpected.txt`]);
    await expect(purgeFixtures({ db, s3: extraS3.client, bucket: 'test-bucket', execute: true })).rejects.toThrow(
      /Safety abort: unexpected S3 key/,
    );
    expect(extraS3.deletedBatches).toHaveLength(0);

    const truncatedS3 = createMemoryS3([...FIXTURE_S3_KEYS], { truncated: true });
    await expect(purgeFixtures({ db, s3: truncatedS3.client, bucket: 'test-bucket', execute: false })).rejects.toThrow(
      /Safety abort: S3 listing.*truncated/,
    );
  });
});
