import { DeleteObjectsCommand, ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { connectDatabase, databaseUrl } from '@gp/db';
import { users } from '@gp/db/auth';
import { categories, gameReports, games, houseAds } from '@gp/db/catalog';
import { dailyGameStats, events, revenueAllocations } from '@gp/db/events';
import { cloudData, leaderboardsDef, scores } from '@gp/db/leaderboard';
import { achievementsDef, achievementsUser, favorites, likes, playSessions, ratings } from '@gp/db/player';
import { builds, gameBackendDomains, studioAgreements, studioGameDefinitions, studioMembers, studios } from '@gp/db/studio';
import { storageConfig } from '@gp/hosting';
import { and, count, eq, inArray, isNotNull, isNull, or, sql, type SQL } from 'drizzle-orm';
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
type PurgeExecutor = Pick<PurgeDb, 'select' | 'delete'>;

export type FixtureDependentFk = {
  tableName: string;
  columnName: string;
  targetTable: 'games' | 'studios';
  policy: 'abort' | 'telemetry';
  table: PgTable;
  column: AnyPgColumn;
  userIdColumn?: AnyPgColumn;
};

export const FIXTURE_DEPENDENT_FKS: readonly FixtureDependentFk[] = [
  { tableName: 'builds', columnName: 'game_id', targetTable: 'games', policy: 'abort', table: builds, column: builds.gameId },
  { tableName: 'game_reports', columnName: 'game_id', targetTable: 'games', policy: 'abort', table: gameReports, column: gameReports.gameId },
  { tableName: 'house_ads', columnName: 'game_id', targetTable: 'games', policy: 'abort', table: houseAds, column: houseAds.gameId },
  { tableName: 'favorites', columnName: 'game_id', targetTable: 'games', policy: 'abort', table: favorites, column: favorites.gameId },
  { tableName: 'likes', columnName: 'game_id', targetTable: 'games', policy: 'abort', table: likes, column: likes.gameId },
  { tableName: 'ratings', columnName: 'game_id', targetTable: 'games', policy: 'abort', table: ratings, column: ratings.gameId },
  { tableName: 'play_sessions', columnName: 'game_id', targetTable: 'games', policy: 'telemetry', table: playSessions, column: playSessions.gameId, userIdColumn: playSessions.userId },
  { tableName: 'achievements_def', columnName: 'game_id', targetTable: 'games', policy: 'abort', table: achievementsDef, column: achievementsDef.gameId },
  { tableName: 'achievements_user', columnName: 'game_id', targetTable: 'games', policy: 'abort', table: achievementsUser, column: achievementsUser.gameId },
  { tableName: 'leaderboards_def', columnName: 'game_id', targetTable: 'games', policy: 'abort', table: leaderboardsDef, column: leaderboardsDef.gameId },
  { tableName: 'scores', columnName: 'game_id', targetTable: 'games', policy: 'abort', table: scores, column: scores.gameId },
  { tableName: 'cloud_data', columnName: 'game_id', targetTable: 'games', policy: 'abort', table: cloudData, column: cloudData.gameId },
  { tableName: 'events', columnName: 'game_id', targetTable: 'games', policy: 'telemetry', table: events, column: events.gameId, userIdColumn: events.userId },
  { tableName: 'daily_game_stats', columnName: 'game_id', targetTable: 'games', policy: 'telemetry', table: dailyGameStats, column: dailyGameStats.gameId },
  { tableName: 'revenue_allocations', columnName: 'game_id', targetTable: 'games', policy: 'abort', table: revenueAllocations, column: revenueAllocations.gameId },
  { tableName: 'revenue_allocations', columnName: 'studio_id', targetTable: 'studios', policy: 'abort', table: revenueAllocations, column: revenueAllocations.studioId },
  { tableName: 'game_backend_domains', columnName: 'game_id', targetTable: 'games', policy: 'abort', table: gameBackendDomains, column: gameBackendDomains.gameId },
  { tableName: 'studio_game_definitions', columnName: 'game_id', targetTable: 'games', policy: 'abort', table: studioGameDefinitions, column: studioGameDefinitions.gameId },
  { tableName: 'studio_members', columnName: 'studio_id', targetTable: 'studios', policy: 'abort', table: studioMembers, column: studioMembers.studioId },
  { tableName: 'studio_agreements', columnName: 'studio_id', targetTable: 'studios', policy: 'abort', table: studioAgreements, column: studioAgreements.studioId },
] as const;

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

async function inspectS3Targets(s3: Pick<S3Client, 'send'>, bucket: string): Promise<string[]> {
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

  return matchedS3Keys;
}

async function inspectAndLockDbTargets(tx: PurgeExecutor, lockForUpdate: boolean) {
  const gamesQuery = tx
    .select({ id: games.id, slug: games.slug, studioId: games.studioId })
    .from(games)
    .where(or(inArray(games.id, fixtureIds), inArray(games.slug, fixtureSlugs), eq(games.studioId, FIXTURE_STUDIO_ID)));
  const candidateGames = lockForUpdate ? await gamesQuery.for('update') : await gamesQuery;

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

  const studiosQuery = tx
    .select({ id: studios.id, name: studios.name, refCode: studios.refCode })
    .from(studios)
    .where(or(eq(studios.id, FIXTURE_STUDIO_ID), eq(studios.refCode, FIXTURE_STUDIO_ID)));
  const candidateStudios = lockForUpdate ? await studiosQuery.for('update') : await studiosQuery;

  for (const studio of candidateStudios) {
    if (studio.id !== FIXTURE_STUDIO_ID || studio.refCode !== FIXTURE_STUDIO_ID) {
      throw new Error(
        `Safety abort: studio (${studio.id}, ref_code=${studio.refCode}) conflicts with fixture studio allowlist.`,
      );
    }
  }

  return {
    matchedGames: candidateGames,
    matchedStudio: candidateStudios[0] ?? null,
  };
}

async function countWhere(tx: PurgeExecutor, table: PgTable, condition: SQL | undefined): Promise<number> {
  if (!condition) return 0;
  const [row] = await tx.select({ total: count() }).from(table).where(condition);
  return Number(row?.total ?? 0);
}

async function collectCascadeCounts(tx: PurgeExecutor, gameIds: string[], hasStudio: boolean) {
  const studioIds = hasStudio ? [FIXTURE_STUDIO_ID] : [];
  const fksByTable = new Map<string, FixtureDependentFk[]>();
  for (const fk of FIXTURE_DEPENDENT_FKS) {
    const group = fksByTable.get(fk.tableName) ?? [];
    group.push(fk);
    fksByTable.set(fk.tableName, group);
  }

  const cascadeCounts: Record<string, number> = {};
  const blockingDetails: string[] = [];

  for (const [tableName, fks] of fksByTable.entries()) {
    const predicates = fks
      .map((fk) => {
        const ids = fk.targetTable === 'games' ? gameIds : studioIds;
        return ids.length > 0 ? inArray(fk.column, ids) : undefined;
      })
      .filter((predicate): predicate is SQL => Boolean(predicate));

    const condition = predicates.length === 0 ? undefined : predicates.length === 1 ? predicates[0] : or(...predicates);
    const userIdCol = fks.find((fk) => fk.userIdColumn)?.userIdColumn;
    if (condition && userIdCol) {
      const authCount = await countWhere(tx, fks[0].table, and(condition, isNotNull(userIdCol)));
      if (authCount > 0) {
        blockingDetails.push(`${tableName} (authenticated user_id IS NOT NULL): ${authCount}`);
      }
      cascadeCounts[tableName] = await countWhere(tx, fks[0].table, and(condition, isNull(userIdCol)));
    } else {
      const total = await countWhere(tx, fks[0].table, condition);
      cascadeCounts[tableName] = total;

      if (total > 0 && fks.some((fk) => fk.policy === 'abort')) {
        blockingDetails.push(`${tableName}: ${total}`);
      }
    }
  }

  return { cascadeCounts, blockingDetails };
}

/**
 * Inspects or purges only the Stitch demo fixtures (`kinetic-fixture`, 9 demo games, and 4 S3 keys)
 * while preserving canonical categories, S3_BUCKET, and all real studio/player data.
 */
export async function purgeFixtures(options: PurgeFixturesOptions): Promise<PurgeFixturesReport> {
  const { db, s3, bucket, execute = false } = options;
  const matchedS3Keys = await inspectS3Targets(s3, bucket);

  const txResult = await db.transaction(async (tx) => {
    // Preserve D29's users -> games -> events lock order so concurrent ensureEventsPartition (SHARE ROW EXCLUSIVE on users, games) never deadlocks (40P01).
    await tx.execute(sql`LOCK TABLE ${users}, ${games} IN ROW EXCLUSIVE MODE`);
    const { matchedGames, matchedStudio } = await inspectAndLockDbTargets(tx, true);
    const gameIds = matchedGames.map((g) => g.id);
    const { cascadeCounts, blockingDetails } = await collectCascadeCounts(tx, gameIds, Boolean(matchedStudio));

    if (blockingDetails.length > 0) {
      throw new Error(
        `Safety abort: non-fixture dependent rows reference fixture games/studio (${blockingDetails.join(', ')}).`,
      );
    }

    const [catRow] = await tx.select({ total: count() }).from(categories);
    const preservedCategoryCount = Number(catRow?.total ?? 0);

    if (!execute) {
      return {
        matchedGames,
        matchedStudio,
        cascadeCounts,
        preservedCategoryCount,
        deletedGamesCount: 0,
        deletedStudioCount: 0,
      };
    }

    if (gameIds.length > 0) {
      for (const fk of FIXTURE_DEPENDENT_FKS) {
        if (fk.policy !== 'telemetry') continue;
        const whereClause = fk.userIdColumn
          ? and(inArray(fk.column, gameIds), isNull(fk.userIdColumn))
          : inArray(fk.column, gameIds);
        const deletedTelemetry = await tx
          .delete(fk.table)
          .where(whereClause)
          .returning({ key: fk.column });
        const expected = cascadeCounts[fk.tableName] ?? 0;
        if (deletedTelemetry.length !== expected) {
          throw new Error(
            `Safety abort: expected to delete ${expected} ${fk.tableName} rows, deleted ${deletedTelemetry.length}.`,
          );
        }
      }

      const allowlistedPairs = or(...matchedGames.map((g) => and(eq(games.id, g.id), eq(games.slug, g.slug))));
      const deletedGames = await tx
        .delete(games)
        .where(and(inArray(games.id, gameIds), eq(games.studioId, FIXTURE_STUDIO_ID), allowlistedPairs))
        .returning({ id: games.id });
      if (deletedGames.length !== matchedGames.length) {
        throw new Error(
          `Safety abort: expected to delete ${matchedGames.length} fixture games, deleted ${deletedGames.length}.`,
        );
      }
    }

    if (matchedStudio) {
      const deletedStudios = await tx
        .delete(studios)
        .where(and(eq(studios.id, FIXTURE_STUDIO_ID), eq(studios.refCode, FIXTURE_STUDIO_ID)))
        .returning({ id: studios.id });
      if (deletedStudios.length !== 1) {
        throw new Error(
          `Safety abort: expected to delete 1 fixture studio, deleted ${deletedStudios.length}.`,
        );
      }
    }

    return {
      matchedGames,
      matchedStudio,
      cascadeCounts,
      preservedCategoryCount,
      deletedGamesCount: matchedGames.length,
      deletedStudioCount: matchedStudio ? 1 : 0,
    };
  });

  if (!execute) {
    return {
      mode: 'dry-run',
      matchedGames: txResult.matchedGames,
      matchedStudio: txResult.matchedStudio,
      cascadeCounts: txResult.cascadeCounts,
      matchedS3Keys,
      preservedCategoryCount: txResult.preservedCategoryCount,
      deletedGamesCount: 0,
      deletedStudioCount: 0,
      deletedS3Count: 0,
    };
  }

  if (matchedS3Keys.length > 0) {
    const deleteResult = await s3.send(
      new DeleteObjectsCommand({
        Bucket: bucket,
        Delete: { Objects: matchedS3Keys.map((Key) => ({ Key })) },
      }),
    );
    if (deleteResult.Errors && deleteResult.Errors.length > 0) {
      const details = deleteResult.Errors.map((e) => `${e.Key ?? 'unknown'}:${e.Code ?? 'Unknown'}`).join(', ');
      throw new Error(`S3 cleanup failed for fixture keys (${details}).`);
    }
  }

  const afterDb = await inspectAndLockDbTargets(db, false);
  const afterS3Keys = await inspectS3Targets(s3, bucket);
  if (afterDb.matchedGames.length > 0 || afterDb.matchedStudio || afterS3Keys.length > 0) {
    throw new Error('Post-cleanup verification failed: fixture rows or S3 objects still remain.');
  }
  const [afterCatRow] = await db.select({ total: count() }).from(categories);

  return {
    mode: 'execute',
    matchedGames: txResult.matchedGames,
    matchedStudio: txResult.matchedStudio,
    cascadeCounts: txResult.cascadeCounts,
    matchedS3Keys,
    preservedCategoryCount: Number(afterCatRow?.total ?? 0),
    deletedGamesCount: txResult.deletedGamesCount,
    deletedStudioCount: txResult.deletedStudioCount,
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
