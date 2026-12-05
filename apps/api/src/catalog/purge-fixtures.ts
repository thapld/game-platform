import { DeleteObjectsCommand, ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { connectDatabase, databaseUrl } from '@gp/db';
import { categories, gameReports, games, houseAds } from '@gp/db/catalog';
import { dailyGameStats, events, revenueAllocations } from '@gp/db/events';
import { cloudData, leaderboardsDef, scores } from '@gp/db/leaderboard';
import { achievementsDef, achievementsUser, favorites, likes, playSessions, ratings } from '@gp/db/player';
import { builds, gameBackendDomains, studioAgreements, studioGameDefinitions, studioMembers, studios } from '@gp/db/studio';
import { storageConfig } from '@gp/hosting';
import { count, eq, inArray, or } from 'drizzle-orm';
import type { AnyPgColumn, PgTable } from 'drizzle-orm/pg-core';

export const FIXTURE_STUDIO_ID = 'kinetic-fixture';
export const FIXTURE_S3_PREFIX = 'games/sample/demo/';

export const FIXTURE_GAMES = [
  { id: 'sample', slug: 'neon-drift-2099' },
  { id: 'smash-karts-arena', slug: 'smash-karts-arena' },
  { id: 'moto-x3m-canyon', slug: 'moto-x3m-canyon' },
  { id: 'sky-striker-ace', slug: 'sky-striker-ace' },
  { id: 'dungeon-dash-quest', slug: 'dungeon-dash-quest' },
  { id: 'soccer-legends-2p', slug: 'soccer-legends-2p' },
  { id: 'prism-block-blast', slug: 'prism-block-blast' },
  { id: 'rooftop-defenders', slug: 'rooftop-defenders' },
  { id: 'sunny-valley-farm', slug: 'sunny-valley-farm' },
] as const;

export const FIXTURE_S3_KEYS = [
  'games/sample/demo/index.html',
  'games/sample/demo/game.js',
  'games/sample/demo/style.css',
  'games/sample/demo/__manifest.json',
] as const;

const fixturePairSet = new Set(FIXTURE_GAMES.map((g) => `${g.id}\0${g.slug}`));
const fixtureIds = FIXTURE_GAMES.map((g) => g.id);
const fixtureSlugs = FIXTURE_GAMES.map((g) => g.slug);
const fixtureS3KeySet = new Set<string>(FIXTURE_S3_KEYS);

export type PurgeDb = ReturnType<typeof connectDatabase>['db'];

export type PurgeFixturesOptions = {
  execute?: boolean;
  db: PurgeDb;
  s3: Pick<S3Client, 'send'>;
  bucket: string;
};

export type PurgeFixturesReport = {
  mode: 'dry-run' | 'execute';
  matchedGames: Array<{ id: string; slug: string; studioId: string }>;
  matchedStudio: { id: string; name: string; refCode: string } | null;
  cascadeCounts: Record<string, number>;
  matchedS3Keys: string[];
  preservedCategoryCount: number;
  deletedGamesCount: number;
  deletedStudioCount: number;
  deletedS3Count: number;
};

async function inspectTargets(db: PurgeDb, s3: Pick<S3Client, 'send'>, bucket: string) {
  const candidateGames = await db
    .select({ id: games.id, slug: games.slug, studioId: games.studioId })
    .from(games)
    .where(or(inArray(games.id, fixtureIds), inArray(games.slug, fixtureSlugs), eq(games.studioId, FIXTURE_STUDIO_ID)));

  for (const game of candidateGames) {
    if (game.studioId !== FIXTURE_STUDIO_ID) {
      throw new Error(
        `Safety abort: game (${game.id}, ${game.slug}) belongs to non-fixture studio "${game.studioId}".`,
      );
    }
    if (!fixturePairSet.has(`${game.id}\0${game.slug}`)) {
      throw new Error(
        `Safety abort: game (${game.id}, ${game.slug}) under studio "${FIXTURE_STUDIO_ID}" is outside the fixture allowlist.`,
      );
    }
  }

  const candidateStudios = await db
    .select({ id: studios.id, name: studios.name, refCode: studios.refCode })
    .from(studios)
    .where(or(eq(studios.id, FIXTURE_STUDIO_ID), eq(studios.refCode, FIXTURE_STUDIO_ID)));

  for (const studio of candidateStudios) {
    if (studio.id !== FIXTURE_STUDIO_ID || studio.refCode !== FIXTURE_STUDIO_ID) {
      throw new Error(
        `Safety abort: studio (${studio.id}, ref_code=${studio.refCode}) conflicts with fixture studio allowlist.`,
      );
    }
  }

  const listResult = await s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: FIXTURE_S3_PREFIX }));
  if (listResult.IsTruncated) {
    throw new Error(`Safety abort: S3 listing for prefix "${FIXTURE_S3_PREFIX}" was truncated.`);
  }
  const matchedS3Keys = (listResult.Contents ?? [])
    .map((obj) => obj.Key)
    .filter((key): key is string => Boolean(key));

  for (const key of matchedS3Keys) {
    if (!fixtureS3KeySet.has(key)) {
      throw new Error(`Safety abort: unexpected S3 key "${key}" under "${FIXTURE_S3_PREFIX}".`);
    }
  }

  return {
    matchedGames: candidateGames,
    matchedStudio: candidateStudios[0] ?? null,
    matchedS3Keys,
  };
}

async function countRows(db: PurgeDb, table: PgTable, column: AnyPgColumn, ids: string[]): Promise<number> {
  if (ids.length === 0) return 0;
  const [row] = await db.select({ total: count() }).from(table).where(inArray(column, ids));
  return Number(row?.total ?? 0);
}

async function collectCascadeCounts(db: PurgeDb, gameIds: string[], hasStudio: boolean) {
  const studioIds = hasStudio ? [FIXTURE_STUDIO_ID] : [];
  const entries = await Promise.all([
    countRows(db, builds, builds.gameId, gameIds).then((n) => ['builds', n] as const),
    countRows(db, gameReports, gameReports.gameId, gameIds).then((n) => ['game_reports', n] as const),
    countRows(db, houseAds, houseAds.gameId, gameIds).then((n) => ['house_ads', n] as const),
    countRows(db, favorites, favorites.gameId, gameIds).then((n) => ['favorites', n] as const),
    countRows(db, likes, likes.gameId, gameIds).then((n) => ['likes', n] as const),
    countRows(db, ratings, ratings.gameId, gameIds).then((n) => ['ratings', n] as const),
    countRows(db, playSessions, playSessions.gameId, gameIds).then((n) => ['play_sessions', n] as const),
    countRows(db, achievementsDef, achievementsDef.gameId, gameIds).then((n) => ['achievements_def', n] as const),
    countRows(db, achievementsUser, achievementsUser.gameId, gameIds).then((n) => ['achievements_user', n] as const),
    countRows(db, leaderboardsDef, leaderboardsDef.gameId, gameIds).then((n) => ['leaderboards_def', n] as const),
    countRows(db, scores, scores.gameId, gameIds).then((n) => ['scores', n] as const),
    countRows(db, cloudData, cloudData.gameId, gameIds).then((n) => ['cloud_data', n] as const),
    countRows(db, events, events.gameId, gameIds).then((n) => ['events', n] as const),
    countRows(db, dailyGameStats, dailyGameStats.gameId, gameIds).then((n) => ['daily_game_stats', n] as const),
    countRows(db, revenueAllocations, revenueAllocations.gameId, gameIds).then((n) => ['revenue_allocations', n] as const),
    countRows(db, gameBackendDomains, gameBackendDomains.gameId, gameIds).then((n) => ['game_backend_domains', n] as const),
    countRows(db, studioGameDefinitions, studioGameDefinitions.gameId, gameIds).then((n) => ['studio_game_definitions', n] as const),
    countRows(db, studioMembers, studioMembers.studioId, studioIds).then((n) => ['studio_members', n] as const),
    countRows(db, studioAgreements, studioAgreements.studioId, studioIds).then((n) => ['studio_agreements', n] as const),
  ]);
  return Object.fromEntries(entries);
}

/**
 * Inspects or purges only the Stitch demo fixtures (`kinetic-fixture`, 9 demo games, and 4 S3 keys)
 * while preserving canonical categories, S3_BUCKET, and all real studio/player data.
 */
export async function purgeFixtures(options: PurgeFixturesOptions): Promise<PurgeFixturesReport> {
  const { db, s3, bucket, execute = false } = options;
  const { matchedGames, matchedStudio, matchedS3Keys } = await inspectTargets(db, s3, bucket);
  const gameIds = matchedGames.map((g) => g.id);
  const cascadeCounts = await collectCascadeCounts(db, gameIds, Boolean(matchedStudio));
  const [catRow] = await db.select({ total: count() }).from(categories);
  const preservedCategoryCount = Number(catRow?.total ?? 0);

  if (!execute) {
    return {
      mode: 'dry-run',
      matchedGames,
      matchedStudio,
      cascadeCounts,
      matchedS3Keys,
      preservedCategoryCount,
      deletedGamesCount: 0,
      deletedStudioCount: 0,
      deletedS3Count: 0,
    };
  }

  await db.transaction(async (tx) => {
    if (gameIds.length > 0) {
      await tx.delete(games).where(inArray(games.id, gameIds));
    }
    if (matchedStudio) {
      await tx.delete(studios).where(eq(studios.id, FIXTURE_STUDIO_ID));
    }
  });

  if (matchedS3Keys.length > 0) {
    await s3.send(
      new DeleteObjectsCommand({
        Bucket: bucket,
        Delete: { Objects: matchedS3Keys.map((Key) => ({ Key })) },
      }),
    );
  }

  const after = await inspectTargets(db, s3, bucket);
  if (after.matchedGames.length > 0 || after.matchedStudio || after.matchedS3Keys.length > 0) {
    throw new Error('Post-cleanup verification failed: fixture rows or S3 objects still remain.');
  }
  const [afterCatRow] = await db.select({ total: count() }).from(categories);

  return {
    mode: 'execute',
    matchedGames,
    matchedStudio,
    cascadeCounts,
    matchedS3Keys,
    preservedCategoryCount: Number(afterCatRow?.total ?? 0),
    deletedGamesCount: matchedGames.length,
    deletedStudioCount: matchedStudio ? 1 : 0,
    deletedS3Count: matchedS3Keys.length,
  };
}

const isMain = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  const args = new Set(process.argv.slice(2));
  for (const arg of args) {
    if (arg !== '--dry-run' && arg !== '--execute') {
      console.error(`Unknown argument: ${arg}. Use --dry-run (default) or --execute.`);
      process.exit(1);
    }
  }
  if (args.has('--dry-run') && args.has('--execute')) {
    console.error('Cannot pass both --dry-run and --execute.');
    process.exit(1);
  }

  const execute = args.has('--execute');
  const { db, close } = connectDatabase(databaseUrl());
  const { bucket, client: s3Config } = storageConfig(process.env);
  const s3 = new S3Client(s3Config);
  try {
    const report = await purgeFixtures({ execute, db, s3, bucket });
    console.log(JSON.stringify(report, null, 2));
  } finally {
    s3.destroy();
    await close();
  }
}
