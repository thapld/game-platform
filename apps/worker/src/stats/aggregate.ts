import type { connectDatabase } from '@gp/db';
import { users } from '@gp/db/auth';
import { gameReports } from '@gp/db/catalog';
import { dailyGameStats, ensureEventsPartition, events, toUtcDateString } from '@gp/db/events';
import { refreshCatalogTrends } from './trending.js';
import { Worker } from 'bullmq';
import { and, eq, inArray, lte, notInArray, sql } from 'drizzle-orm';

type Database = ReturnType<typeof connectDatabase>['db'];

export type DailyGameRollup = {
  statDate: string;
  gameId: string;
  plays: number;
  playsPortal: number;
  playsStudio: number;
  uniquePlayers: number;
  loadsStarted: number;
  loadsSucceeded: number;
  gameplayStops: number;
  happytimeCount: number;
  adImpressionsPortal: number;
  adImpressionsStudio: number;
};

/**
 * Rolls up raw analytics events for a single UTC date into `daily_game_stats`.
 */
export async function aggregateDailyStats(
  db: Database,
  dateInput: Date | string,
  gameIds?: string[],
): Promise<{ statDate: string; gamesUpdated: number; stats: DailyGameRollup[] }> {
  const statDate = toUtcDateString(dateInput);
  const scopedIds = gameIds?.length ? [...new Set(gameIds)] : undefined;
  const whereClause = scopedIds
    ? and(eq(events.eventDate, statDate), inArray(events.gameId, scopedIds))
    : eq(events.eventDate, statDate);

  const aggregated = await db
    .select({
      gameId: events.gameId,
      plays: sql<number>`count(*) filter (where ${events.eventType} = 'gameplayStart')::int`,
      playsPortal: sql<number>`count(*) filter (where ${events.eventType} = 'gameplayStart' and ${events.trafficSource} = 'portal')::int`,
      playsStudio: sql<number>`count(*) filter (where ${events.eventType} = 'gameplayStart' and ${events.trafficSource} = 'studio')::int`,
      uniquePlayers: sql<number>`count(distinct coalesce(${events.userId}, ${events.sessionId}))::int`,
      loadsStarted: sql<number>`count(*) filter (where ${events.eventType} = 'loadingStart')::int`,
      loadsSucceeded: sql<number>`count(*) filter (where ${events.eventType} = 'loadingStop')::int`,
      gameplayStops: sql<number>`count(*) filter (where ${events.eventType} = 'gameplayStop')::int`,
      happytimeCount: sql<number>`count(*) filter (where ${events.eventType} = 'happytime')::int`,
      adImpressionsPortal: sql<number>`count(*) filter (where ${events.eventType} = 'adImpression' and ${events.trafficSource} = 'portal')::int`,
      adImpressionsStudio: sql<number>`count(*) filter (where ${events.eventType} = 'adImpression' and ${events.trafficSource} = 'studio')::int`,
    })
    .from(events)
    .where(whereClause)
    .groupBy(events.gameId);

  const now = new Date();
  const stats: DailyGameRollup[] = aggregated.map((row) => ({ statDate, ...row }));

  await db.transaction(async (tx) => {
    for (const row of stats) {
      await tx
        .insert(dailyGameStats)
        .values({ ...row, updatedAt: now })
        .onConflictDoUpdate({
          target: [dailyGameStats.statDate, dailyGameStats.gameId],
          set: {
            plays: row.plays,
            playsPortal: row.playsPortal,
            playsStudio: row.playsStudio,
            uniquePlayers: row.uniquePlayers,
            loadsStarted: row.loadsStarted,
            loadsSucceeded: row.loadsSucceeded,
            gameplayStops: row.gameplayStops,
            happytimeCount: row.happytimeCount,
            adImpressionsPortal: row.adImpressionsPortal,
            adImpressionsStudio: row.adImpressionsStudio,
            updatedAt: now,
          },
        });
    }

    const activeGameIds = stats.map((row) => row.gameId);
    if (scopedIds) {
      const missingIds = scopedIds.filter((id) => !activeGameIds.includes(id));
      if (missingIds.length) {
        await tx.delete(dailyGameStats).where(and(eq(dailyGameStats.statDate, statDate), inArray(dailyGameStats.gameId, missingIds)));
      }
    } else if (activeGameIds.length > 0) {
      await tx.delete(dailyGameStats).where(and(eq(dailyGameStats.statDate, statDate), notInArray(dailyGameStats.gameId, activeGameIds)));
    } else {
      await tx.delete(dailyGameStats).where(eq(dailyGameStats.statDate, statDate));
    }
  });

  return { statDate, gamesUpdated: stats.length, stats };
}

export type StatsWorkerOptions = {
  db: Database;
  redisUrl: string;
  queuePrefix?: string;
  synthetic?: () => Promise<void>;
};

export function yesterdayUtcDateString(now = new Date()): string {
  return toUtcDateString(new Date(now.getTime() - 86_400_000));
}

export function createStatsWorker({ db, redisUrl, queuePrefix, synthetic }: StatsWorkerOptions) {
  const worker = new Worker<{ date?: string }>('daily-stats', async (job) => {
    const now = new Date();
    if (job.name === 'synthetic') return synthetic?.();
    if (job.name === 'catalog-trends') return refreshCatalogTrends(db, now);
    if (job.name === 'purge-accounts') {
      const cutoff = new Date(now.getTime() - 30 * 86_400_000);
      return db.transaction(async (tx) => {
        const candidates = await tx.select({ id: users.id }).from(users).where(lte(users.deletedAt, cutoff))
          .orderBy(users.id).for('update');
        const ids = candidates.map(({ id }) => id);
        if (ids.length) {
          // Canonical D29/D39 lock order: acquire ROW EXCLUSIVE on users before deleting from events.
          await tx.execute(sql`LOCK TABLE ${users} IN ROW EXCLUSIVE MODE`);
          await tx.delete(events).where(inArray(events.userId, ids));
          await tx.delete(gameReports).where(inArray(gameReports.userId, ids));
          await tx.delete(users).where(inArray(users.id, ids));
        }
        return { purged: ids.length };
      });
    }
    const targetDate = job.data?.date ?? yesterdayUtcDateString(now);
    await ensureEventsPartition(db, targetDate);
    for (let offset = 0; offset <= 7; offset += 1) {
      await ensureEventsPartition(db, toUtcDateString(new Date(now.getTime() + offset * 86_400_000)));
    }
    return aggregateDailyStats(db, targetDate);
  }, {
    prefix: queuePrefix,
    connection: { url: redisUrl, maxRetriesPerRequest: null },
  });

  return { worker };
}
