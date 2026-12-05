import { randomInt } from 'node:crypto';
import { DeleteObjectsCommand, ListObjectsV2Command, type S3Client } from '@aws-sdk/client-s3';
import { connectDatabase, databaseUrl } from '@gp/db';
import { users } from '@gp/db/auth';
import { categories, gameReports, games, houseAds } from '@gp/db/catalog';
import { dailyGameStats, ensureEventsPartition, events, revenueAllocations, revenueImports } from '@gp/db/events';
import { cloudData, leaderboardsDef, scores } from '@gp/db/leaderboard';
import { achievementsDef, achievementsUser, favorites, likes, playSessions, ratings } from '@gp/db/player';
import { builds, gameBackendDomains, studioAgreements, studioGameDefinitions, studioMembers, studios } from '@gp/db/studio';
import { eq, inArray, sql } from 'drizzle-orm';
import { execFile } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, afterEach, describe, expect, test } from 'vitest';
import { bootstrapCategories } from '../src/catalog/bootstrap-categories.js';
import { defaultCategories } from '../src/catalog/categories.js';
import { fixtureGames } from '../src/catalog/fixtures.js';
import {
  FIXTURE_DEPENDENT_FKS,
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

  test('spawning src/catalog/seed.ts in NODE_ENV=production exits non-zero without touching DB', async () => {
    const seedPath = resolve(import.meta.dirname, '../src/catalog/seed.ts');
    const tsxBin = resolve(import.meta.dirname, '../node_modules/.bin/tsx');
    const result = await new Promise<{
      code: number | null;
      signal: NodeJS.Signals | null;
      killed: boolean;
      stderr: string;
    }>((resolvePromise) => {
      execFile(
        tsxBin,
        [seedPath],
        {
          env: {
            ...process.env,
            NODE_ENV: 'production',
            GP_SEED_FIXTURES: '',
            DATABASE_URL: 'postgres://invalid:invalid@127.0.0.1:1/unreachable',
          },
          encoding: 'utf8',
          timeout: 10_000,
        },
        (err, _stdout, stderr) => {
          resolvePromise({
            code: err ? (typeof err.code === 'number' ? err.code : null) : 0,
            signal: err?.signal ?? null,
            killed: err?.killed ?? false,
            stderr,
          });
        },
      );
    });

    expect(result.killed).toBe(false);
    expect(result.signal).toBeNull();
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('GP_SEED_FIXTURES=true');
    expect(result.stderr).not.toContain('ECONNREFUSED');
  }, 15_000);
});

describe('bootstrapCategories and purgeFixtures', () => {
  const { db, close } = connectDatabase(databaseUrl());
  const testRunId = crypto.randomUUID().slice(0, 8);
  const realStudioId = `real-studio-${testRunId}`;
  const realGameId = `real-game-${testRunId}`;
  const tempIdsToCleanup: {
    games: string[];
    studios: string[];
    users: string[];
    revenueImports: string[];
  } = { games: [], studios: [], users: [], revenueImports: [] };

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
  }

  async function createTestUser(suffix: string) {
    const userId = `fixture-test-user-${testRunId}-${suffix}`;
    tempIdsToCleanup.users.push(userId);
    await db.insert(users).values({
      id: userId,
      name: `Test User ${suffix}`,
      email: `${userId}@example.test`,
      emailVerified: true,
      username: `fixture_test_${testRunId}_${suffix}`,
    });
    return userId;
  }

  afterEach(async () => {
    if (tempIdsToCleanup.revenueImports.length > 0) {
      await db.delete(revenueImports).where(inArray(revenueImports.id, tempIdsToCleanup.revenueImports.splice(0)));
    }
    if (tempIdsToCleanup.games.length > 0) {
      await db.delete(games).where(inArray(games.id, tempIdsToCleanup.games.splice(0)));
    }
    if (tempIdsToCleanup.studios.length > 0) {
      await db.delete(studios).where(inArray(studios.id, tempIdsToCleanup.studios.splice(0)));
    }
    if (tempIdsToCleanup.users.length > 0) {
      await db.delete(users).where(inArray(users.id, tempIdsToCleanup.users.splice(0)));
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

  test('purgeFixtures dry-run reports exact targets and allowed telemetry without mutating DB or S3', async () => {
    await seedTestFixtures();
    const today = new Date().toISOString().slice(0, 10);
    await ensureEventsPartition(db, today);
    await db.insert(playSessions).values({
      id: `telemetry-ps-${testRunId}`,
      gameId: 'sample',
      durationSeconds: 15,
    });
    await db.insert(dailyGameStats).values({
      statDate: today,
      gameId: 'sample',
      plays: 3,
    });
    await db.insert(events).values({
      id: `telemetry-ev-${testRunId}`,
      gameId: 'sample',
      eventType: 'launch',
      eventDate: today,
    });
    const s3 = createMemoryS3([...FIXTURE_S3_KEYS, 'games/real-game/v1/index.html']);

    const report = await purgeFixtures({ db, s3: s3.client, bucket: 'test-bucket', execute: false });

    expect(report.mode).toBe('dry-run');
    expect(report.matchedGames).toHaveLength(FIXTURE_GAMES.length);
    expect(report.matchedStudio).toEqual({
      id: FIXTURE_STUDIO_ID,
      name: 'Studio Kinetic',
      refCode: FIXTURE_STUDIO_ID,
    });
    expect(report.cascadeCounts.play_sessions).toBeGreaterThanOrEqual(1);
    expect(report.cascadeCounts.daily_game_stats).toBeGreaterThanOrEqual(1);
    expect(report.cascadeCounts.events).toBeGreaterThanOrEqual(1);
    expect(report.cascadeCounts.builds).toBe(0);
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

  test('purgeFixtures --execute deletes only fixture rows, allowed telemetry, and 4 S3 keys, preserves categories and real data, and is idempotent', async () => {
    await seedTestFixtures();
    const today = new Date().toISOString().slice(0, 10);
    await ensureEventsPartition(db, today);
    await db.insert(playSessions).values({
      id: `telemetry-ps-exec-${testRunId}`,
      gameId: 'sample',
      durationSeconds: 30,
    });
    await db.insert(dailyGameStats).values({
      statDate: today,
      gameId: 'sample',
      plays: 5,
    });
    await db.insert(events).values({
      id: `telemetry-ev-exec-${testRunId}`,
      gameId: 'sample',
      eventType: 'launch',
      eventDate: today,
    });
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
    expect(first.cascadeCounts.play_sessions).toBeGreaterThanOrEqual(1);
    expect(first.cascadeCounts.daily_game_stats).toBeGreaterThanOrEqual(1);
    expect(first.cascadeCounts.events).toBeGreaterThanOrEqual(1);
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

    // Telemetry rows for fixture games are deleted.
    expect(await db.select({ id: playSessions.id }).from(playSessions).where(eq(playSessions.gameId, 'sample'))).toHaveLength(0);
    expect(await db.select({ gameId: dailyGameStats.gameId }).from(dailyGameStats).where(eq(dailyGameStats.gameId, 'sample'))).toHaveLength(0);
    expect(await db.select({ id: events.id }).from(events).where(eq(events.gameId, 'sample'))).toHaveLength(0);

    // Re-running is idempotent.
    const second = await purgeFixtures({ db, s3: s3.client, bucket: 'test-bucket', execute: true });
    expect(second.deletedGamesCount).toBe(0);
    expect(second.deletedStudioCount).toBe(0);
    expect(second.deletedS3Count).toBe(0);
    expect(second.preservedCategoryCount).toBeGreaterThanOrEqual(7);
  });

  test('purgeFixtures aborts in dry-run and execute when play_sessions has an authenticated user_id IS NOT NULL row', async () => {
    await seedTestFixtures();
    const userId = await createTestUser('auth-ps');
    const sessionId = `auth-ps-${testRunId}`;
    await db.insert(playSessions).values({
      id: sessionId,
      userId,
      gameId: 'sample',
      durationSeconds: 45,
    });
    const s3 = createMemoryS3([...FIXTURE_S3_KEYS]);

    await expect(purgeFixtures({ db, s3: s3.client, bucket: 'test-bucket', execute: false })).rejects.toThrow(
      /Safety abort:.*play_sessions/,
    );
    await expect(purgeFixtures({ db, s3: s3.client, bucket: 'test-bucket', execute: true })).rejects.toThrow(
      /Safety abort:.*play_sessions/,
    );

    expect(s3.deletedBatches).toHaveLength(0);
    expect(await db.select({ id: playSessions.id }).from(playSessions).where(eq(playSessions.id, sessionId))).toHaveLength(1);
    expect(await db.select({ id: games.id }).from(games).where(eq(games.studioId, FIXTURE_STUDIO_ID))).toHaveLength(
      FIXTURE_GAMES.length,
    );
    expect(await db.select({ id: studios.id }).from(studios).where(eq(studios.id, FIXTURE_STUDIO_ID))).toHaveLength(1);
  });

  test('purgeFixtures aborts in dry-run and execute when events has an authenticated user_id IS NOT NULL row', async () => {
    await seedTestFixtures();
    const userId = await createTestUser('auth-ev');
    const today = new Date().toISOString().slice(0, 10);
    await ensureEventsPartition(db, today);
    const eventId = `auth-ev-${testRunId}`;
    await db.insert(events).values({
      id: eventId,
      userId,
      gameId: 'sample',
      eventType: 'launch',
      eventDate: today,
    });
    const s3 = createMemoryS3([...FIXTURE_S3_KEYS]);

    await expect(purgeFixtures({ db, s3: s3.client, bucket: 'test-bucket', execute: false })).rejects.toThrow(
      /Safety abort:.*events/,
    );
    await expect(purgeFixtures({ db, s3: s3.client, bucket: 'test-bucket', execute: true })).rejects.toThrow(
      /Safety abort:.*events/,
    );

    expect(s3.deletedBatches).toHaveLength(0);
    expect(await db.select({ id: events.id }).from(events).where(eq(events.id, eventId))).toHaveLength(1);
    expect(await db.select({ id: games.id }).from(games).where(eq(games.studioId, FIXTURE_STUDIO_ID))).toHaveLength(
      FIXTURE_GAMES.length,
    );
    expect(await db.select({ id: studios.id }).from(studios).where(eq(studios.id, FIXTURE_STUDIO_ID))).toHaveLength(1);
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

  test('purgeFixtures aborts on blocking account, studio, and money dependent rows (favorites, builds, revenue_allocations by studio_id)', async () => {
    // 1. favorites (player/account data)
    await seedTestFixtures();
    const userId = await createTestUser('fav');
    await db.insert(favorites).values({ userId, gameId: 'sample' });
    const s3Fav = createMemoryS3([...FIXTURE_S3_KEYS]);
    await expect(purgeFixtures({ db, s3: s3Fav.client, bucket: 'test-bucket', execute: false })).rejects.toThrow(
      /Safety abort:.*favorites: 1/,
    );
    await expect(purgeFixtures({ db, s3: s3Fav.client, bucket: 'test-bucket', execute: true })).rejects.toThrow(
      /Safety abort:.*favorites: 1/,
    );
    expect(s3Fav.deletedBatches).toHaveLength(0);
    expect(await db.select({ id: games.id }).from(games).where(eq(games.studioId, FIXTURE_STUDIO_ID))).toHaveLength(
      FIXTURE_GAMES.length,
    );
    await db.delete(favorites).where(eq(favorites.userId, userId));

    // 2. builds (studio build data)
    await db.insert(builds).values({
      id: `blocking-build-${testRunId}`,
      gameId: 'sample',
      version: '1.0.0',
      size: 1024,
      status: 'approved',
    });
    const s3Builds = createMemoryS3([...FIXTURE_S3_KEYS]);
    await expect(purgeFixtures({ db, s3: s3Builds.client, bucket: 'test-bucket', execute: true })).rejects.toThrow(
      /Safety abort:.*builds: 1/,
    );
    expect(s3Builds.deletedBatches).toHaveLength(0);
    await db.delete(builds).where(eq(builds.id, `blocking-build-${testRunId}`));

    // 3. revenue_allocations by studio_id (even when game_id is a non-fixture game!)
    tempIdsToCleanup.studios.push(realStudioId);
    tempIdsToCleanup.games.push(realGameId);
    const importId = `rev-import-${testRunId}`;
    tempIdsToCleanup.revenueImports.push(importId);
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
    await db.insert(revenueImports).values({
      id: importId,
      filename: 'test.csv',
      csvContent: 'date,gross_revenue_cents\n2026-12-05,100',
    });
    await db.insert(revenueAllocations).values({
      id: `rev-alloc-${testRunId}`,
      importId,
      statDate: '2026-12-05',
      gameId: realGameId,
      studioId: FIXTURE_STUDIO_ID,
      trafficSource: 'portal',
      shareBps: 5000,
    });
    const s3Rev = createMemoryS3([...FIXTURE_S3_KEYS]);
    await expect(purgeFixtures({ db, s3: s3Rev.client, bucket: 'test-bucket', execute: false })).rejects.toThrow(
      /Safety abort:.*revenue_allocations: 1/,
    );
    await expect(purgeFixtures({ db, s3: s3Rev.client, bucket: 'test-bucket', execute: true })).rejects.toThrow(
      /Safety abort:.*revenue_allocations: 1/,
    );
    expect(s3Rev.deletedBatches).toHaveLength(0);
    expect(await db.select({ id: studios.id }).from(studios).where(eq(studios.id, FIXTURE_STUDIO_ID))).toHaveLength(1);
  });

  test('purgeFixtures aborts on all remaining blocking FK table classes', async () => {
    await seedTestFixtures();
    const userId = await createTestUser('all-classes');
    const s3 = createMemoryS3([...FIXTURE_S3_KEYS]);

    // studio_members
    await db.insert(studioMembers).values({ studioId: FIXTURE_STUDIO_ID, userId });
    await expect(purgeFixtures({ db, s3: s3.client, bucket: 'test-bucket', execute: true })).rejects.toThrow(
      /Safety abort:.*studio_members: 1/,
    );
    await db.delete(studioMembers).where(eq(studioMembers.userId, userId));

    // studio_agreements
    await db.insert(studioAgreements).values({ studioId: FIXTURE_STUDIO_ID, version: 'v1', acceptedBy: userId });
    await expect(purgeFixtures({ db, s3: s3.client, bucket: 'test-bucket', execute: true })).rejects.toThrow(
      /Safety abort:.*studio_agreements: 1/,
    );
    await db.delete(studioAgreements).where(eq(studioAgreements.studioId, FIXTURE_STUDIO_ID));

    // likes, ratings, cloud_data, game_reports, house_ads, game_backend_domains, studio_game_definitions
    await db.insert(likes).values({ userId, gameId: 'sample' });
    await expect(purgeFixtures({ db, s3: s3.client, bucket: 'test-bucket', execute: true })).rejects.toThrow(
      /Safety abort:.*likes: 1/,
    );
    await db.delete(likes).where(eq(likes.userId, userId));

    await db.insert(ratings).values({ userId, gameId: 'sample', score: 5 });
    await expect(purgeFixtures({ db, s3: s3.client, bucket: 'test-bucket', execute: true })).rejects.toThrow(
      /Safety abort:.*ratings: 1/,
    );
    await db.delete(ratings).where(eq(ratings.userId, userId));

    await db.insert(cloudData).values({ userId, gameId: 'sample', key: 'save', value: { hp: 10 }, sizeBytes: 10 });
    await expect(purgeFixtures({ db, s3: s3.client, bucket: 'test-bucket', execute: true })).rejects.toThrow(
      /Safety abort:.*cloud_data: 1/,
    );
    await db.delete(cloudData).where(eq(cloudData.userId, userId));

    await db.insert(gameReports).values({ id: `rep-${testRunId}`, gameId: 'sample', userId, detail: 'bug' });
    await expect(purgeFixtures({ db, s3: s3.client, bucket: 'test-bucket', execute: true })).rejects.toThrow(
      /Safety abort:.*game_reports: 1/,
    );
    await db.delete(gameReports).where(eq(gameReports.id, `rep-${testRunId}`));

    await db.insert(houseAds).values({
      id: `ad-${testRunId}`,
      gameId: 'sample',
      title: { en: 'Ad', vi: 'Ad' },
      imageUrl: 'https://example.test/ad.png',
    });
    await expect(purgeFixtures({ db, s3: s3.client, bucket: 'test-bucket', execute: true })).rejects.toThrow(
      /Safety abort:.*house_ads: 1/,
    );
    await db.delete(houseAds).where(eq(houseAds.id, `ad-${testRunId}`));

    await db.insert(gameBackendDomains).values({ gameId: 'sample', origin: 'https://api.example.test' });
    await expect(purgeFixtures({ db, s3: s3.client, bucket: 'test-bucket', execute: true })).rejects.toThrow(
      /Safety abort:.*game_backend_domains: 1/,
    );
    await db.delete(gameBackendDomains).where(eq(gameBackendDomains.gameId, 'sample'));

    await db.insert(studioGameDefinitions).values({ gameId: 'sample', achievements: [], leaderboards: [] });
    await expect(purgeFixtures({ db, s3: s3.client, bucket: 'test-bucket', execute: true })).rejects.toThrow(
      /Safety abort:.*studio_game_definitions: 1/,
    );
    await db.delete(studioGameDefinitions).where(eq(studioGameDefinitions.gameId, 'sample'));

    // achievements_def & achievements_user
    await db.insert(achievementsDef).values({
      gameId: 'sample',
      id: 'ach1',
      name: { en: 'First', vi: 'First' },
      xp: 10,
    });
    await db.insert(achievementsUser).values({
      userId,
      gameId: 'sample',
      achievementId: 'ach1',
      progress: 1,
      unlocked: true,
    });
    await expect(purgeFixtures({ db, s3: s3.client, bucket: 'test-bucket', execute: true })).rejects.toThrow(
      /Safety abort:.*achievements_def: 1.*achievements_user: 1/,
    );
    await db.delete(achievementsDef).where(eq(achievementsDef.gameId, 'sample'));

    // leaderboards_def & scores
    await db.insert(leaderboardsDef).values({
      gameId: 'sample',
      id: 'lb1',
      name: { en: 'Top', vi: 'Top' },
      min: 0,
      max: 1000,
    });
    await db.insert(scores).values({
      gameId: 'sample',
      boardId: 'lb1',
      userId,
      score: 42,
    });
    await expect(purgeFixtures({ db, s3: s3.client, bucket: 'test-bucket', execute: true })).rejects.toThrow(
      /Safety abort:.*leaderboards_def: 1.*scores: 1/,
    );
    await db.delete(leaderboardsDef).where(eq(leaderboardsDef.gameId, 'sample'));
  });

  test('purgeFixtures runs inside one db.transaction and rolls back on deleted row-count mismatch', async () => {
    await seedTestFixtures();
    await db.insert(playSessions).values({
      id: `rollback-ps-${testRunId}`,
      gameId: 'sample',
      durationSeconds: 10,
    });
    const s3 = createMemoryS3([...FIXTURE_S3_KEYS]);

    let txCount = 0;
    const wrappedDb = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop === 'transaction') {
          return async (fn: (tx: unknown) => Promise<unknown>) => {
            txCount += 1;
            return target.transaction(async (realTx) => {
              const txProxy = new Proxy(realTx, {
                get(txTarget, txProp, txReceiver) {
                  if (txProp === 'delete') {
                    return (table: unknown) => {
                      const builder = txTarget.delete(table as never);
                      if (table === studios) {
                        return {
                          where: () => ({
                            returning: async () => [],
                          }),
                        };
                      }
                      return builder;
                    };
                  }
                  return Reflect.get(txTarget, txProp, txReceiver);
                },
              });
              return fn(txProxy);
            });
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });

    await expect(
      purgeFixtures({ db: wrappedDb, s3: s3.client, bucket: 'test-bucket', execute: true }),
    ).rejects.toThrow(/Safety abort:.*expected to delete 1 fixture studio, deleted 0/);

    expect(txCount).toBe(1);
    expect(s3.deletedBatches).toHaveLength(0);
    // Transaction rolled back: all 9 fixture games, the studio, and the telemetry row still exist!
    expect(await db.select({ id: games.id }).from(games).where(eq(games.studioId, FIXTURE_STUDIO_ID))).toHaveLength(
      FIXTURE_GAMES.length,
    );
    expect(await db.select({ id: studios.id }).from(studios).where(eq(studios.id, FIXTURE_STUDIO_ID))).toHaveLength(1);
    expect(await db.select({ id: playSessions.id }).from(playSessions).where(eq(playSessions.gameId, 'sample'))).toHaveLength(1);
  });

  test('every FK to games or studios in packages/db migrations is classified in FIXTURE_DEPENDENT_FKS', () => {
    const migrationsDir = resolve(import.meta.dirname, '../../../packages/db/migrations');
    const sqlFiles = readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
    const fkRegex = /ALTER TABLE "([^"]+)" ADD CONSTRAINT "[^"]+" FOREIGN KEY \("([^"]+)"\) REFERENCES "public"\."(games|studios)"\("id"\)/g;

    const migrationFks: Array<{ tableName: string; columnName: string; targetTable: string }> = [];
    for (const file of sqlFiles) {
      const content = readFileSync(resolve(migrationsDir, file), 'utf8');
      for (const match of content.matchAll(fkRegex)) {
        migrationFks.push({
          tableName: match[1],
          columnName: match[2],
          targetTable: match[3],
        });
      }
    }

    expect(migrationFks.length).toBeGreaterThan(0);
    const classified = new Set(FIXTURE_DEPENDENT_FKS.map((fk) => `${fk.tableName}.${fk.columnName}->${fk.targetTable}`));
    for (const fk of migrationFks) {
      expect(
        classified.has(`${fk.tableName}.${fk.columnName}->${fk.targetTable}`),
        `Unclassified FK in migrations: ${fk.tableName}.${fk.columnName} -> ${fk.targetTable}`,
      ).toBe(true);
    }
  });

  test('purgeFixtures and ensureEventsPartition run concurrently without 40P01 deadlock', async () => {
    await seedTestFixtures();
    const today = new Date().toISOString().slice(0, 10);
    await ensureEventsPartition(db, today);
    await db.insert(events).values({
      id: `concurrency-ev-${testRunId}`,
      gameId: 'sample',
      eventType: 'launch',
      eventDate: today,
    });

    const day = new Date(Date.UTC(2150 + randomInt(50), randomInt(12), 1 + randomInt(28)));
    const partitionName = `events_${day.toISOString().slice(0, 10).replaceAll('-', '')}`;

    let reachedEventsDelete!: () => void;
    const atEventsDelete = new Promise<void>((resolve) => {
      reachedEventsDelete = resolve;
    });
    let resumePurge!: () => void;
    const allowPurgeContinue = new Promise<void>((resolve) => {
      resumePurge = resolve;
    });

    const wrappedDb = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop === 'transaction') {
          return async (fn: (tx: unknown) => Promise<unknown>) =>
            target.transaction(async (realTx) => {
              const txProxy = new Proxy(realTx, {
                get(txTarget, txProp, txReceiver) {
                  if (txProp === 'delete') {
                    return (table: unknown) => {
                      const builder = txTarget.delete(table as never);
                      if (table === events) {
                        reachedEventsDelete();
                        const origWhere = builder.where.bind(builder);
                        return {
                          where: (condition: unknown) => {
                            const afterWhere = origWhere(condition as never);
                            return {
                              returning: async (fields: unknown) => {
                                await allowPurgeContinue;
                                return afterWhere.returning(fields as never);
                              },
                            };
                          },
                        };
                      }
                      return builder;
                    };
                  }
                  return Reflect.get(txTarget, txProp, txReceiver);
                },
              });
              return fn(txProxy);
            });
        }
        return Reflect.get(target, prop, receiver);
      },
    });

    const s3 = createMemoryS3([...FIXTURE_S3_KEYS]);
    const purgePromise = purgeFixtures({ db: wrappedDb, s3: s3.client, bucket: 'test-bucket', execute: true });
    await atEventsDelete;

    const partitionPromise = ensureEventsPartition(db, day);
    try {
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const rows = (await db.execute(sql`
          SELECT count(*)::int AS "waiting"
          FROM pg_locks l
          JOIN pg_class c ON c.oid = l.relation
          WHERE NOT l.granted AND c.relname IN ('users', 'games', 'events', 'events_default')
        `)) as unknown as Array<{ waiting: number }>;
        if ((rows[0]?.waiting ?? 0) > 0) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    } finally {
      resumePurge();
    }

    const [purgeResult, partitionResult] = await Promise.allSettled([purgePromise, partitionPromise]);
    await db.execute(sql.raw(`DROP TABLE IF EXISTS "${partitionName}"`));

    expect(purgeResult.status).toBe('fulfilled');
    expect(partitionResult).toEqual({ status: 'fulfilled', value: partitionName });
  });
});
