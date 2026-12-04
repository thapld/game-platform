import { randomUUID } from 'node:crypto';
import type { connectDatabase } from '@gp/db';
import { games } from '@gp/db/catalog';
import {
  dailyGameStats, parseRevenueCsv, revenueAllocations, revenueImports, type TrafficSource,
} from '@gp/db/events';
import { studios } from '@gp/db/studio';
import { Worker } from 'bullmq';
import { and, eq, sql } from 'drizzle-orm';

type Database = ReturnType<typeof connectDatabase>['db'];

export const PORTAL_SHARE_BPS = 5000;
export const STUDIO_SHARE_BPS = 10000;

type ImpressionBucket = {
  statDate: string;
  gameId: string;
  studioId: string;
  trafficSource: TrafficSource;
  impressions: number;
};

type AllocatedBucket = ImpressionBucket & {
  grossCents: number;
};

/**
 * Distributes integer `totalCents` across buckets proportional to `impressions`
 * using the largest remainder method so allocated cents sum exactly to `totalCents`.
 */
function apportionByImpressions(totalCents: number, buckets: ImpressionBucket[]): AllocatedBucket[] {
  if (buckets.length === 0) return [];
  const totalImpressions = buckets.reduce((sum, bucket) => sum + bucket.impressions, 0);
  if (totalImpressions <= 0 || totalCents <= 0) {
    return buckets.map((bucket) => ({ ...bucket, grossCents: 0 }));
  }

  const shares = buckets.map((bucket, index) => {
    const exact = (totalCents * bucket.impressions) / totalImpressions;
    const floor = Math.floor(exact);
    return { index, bucket, floor, remainder: exact - floor };
  });

  const allocatedSum = shares.reduce((sum, entry) => sum + entry.floor, 0);
  const leftover = totalCents - allocatedSum;

  const byRemainder = [...shares].sort((a, b) => {
    if (b.remainder !== a.remainder) return b.remainder - a.remainder;
    const gameCmp = a.bucket.gameId.localeCompare(b.bucket.gameId);
    if (gameCmp !== 0) return gameCmp;
    return a.bucket.trafficSource.localeCompare(b.bucket.trafficSource);
  });

  for (let i = 0; i < leftover; i += 1) {
    shares[byRemainder[i].index].floor += 1;
  }

  return shares.map(({ bucket, floor }) => ({ ...bucket, grossCents: floor }));
}

export type AllocatedRow = {
  id: string;
  importId: string;
  statDate: string;
  gameId: string;
  studioId: string;
  trafficSource: TrafficSource;
  impressions: number;
  grossCents: number;
  shareBps: number;
  studioNetCents: number;
  portalNetCents: number;
};

/**
 * Allocates daily gross CSV revenue across games and traffic sources proportional to
 * ad impressions, applying 50% studio share for `portal` traffic and 100% for `studio` referrals.
 */
export async function allocateRevenue(
  db: Database,
  importId: string,
): Promise<{ importId: string; status: 'completed'; allocations: AllocatedRow[] }> {
  const [imp] = await db.select().from(revenueImports).where(eq(revenueImports.id, importId));
  if (!imp) throw new Error(`Revenue import not found: ${importId}`);

  await db
    .update(revenueImports)
    .set({ status: 'processing', errorMessage: null })
    .where(eq(revenueImports.id, importId));

  try {
    const rows = imp.rows.length > 0 ? imp.rows : parseRevenueCsv(imp.csvContent);

    const allocations = await db.transaction(async (tx) => {
      await tx.delete(revenueAllocations).where(eq(revenueAllocations.importId, importId));

      const merged = new Map<string, AllocatedBucket>();
      const clearedDays = new Set<string>();
      const clearedGameDays = new Set<string>();
      const addAllocated = (item: AllocatedBucket) => {
        const key = `${item.statDate}:${item.gameId}:${item.trafficSource}`;
        const existing = merged.get(key);
        if (existing) {
          existing.impressions += item.impressions;
          existing.grossCents += item.grossCents;
        } else {
          merged.set(key, { ...item });
        }
      };

      for (const row of rows) {
        if (row.gameId) {
          clearedGameDays.add(`${row.date}:${row.gameId}`);
          const [game] = await tx
            .select({ id: games.id, studioId: games.studioId })
            .from(games)
            .innerJoin(studios, eq(studios.id, games.studioId))
            .where(eq(games.id, row.gameId));
          if (!game) throw new Error(`Unknown game_id or missing studio in revenue import: ${row.gameId}`);

          const [stat] = await tx
            .select({
              adImpressionsPortal: dailyGameStats.adImpressionsPortal,
              adImpressionsStudio: dailyGameStats.adImpressionsStudio,
            })
            .from(dailyGameStats)
            .where(and(eq(dailyGameStats.statDate, row.date), eq(dailyGameStats.gameId, row.gameId)));

          const buckets: ImpressionBucket[] = [];
          if (stat && stat.adImpressionsPortal > 0) {
            buckets.push({
              statDate: row.date,
              gameId: game.id,
              studioId: game.studioId,
              trafficSource: 'portal',
              impressions: stat.adImpressionsPortal,
            });
          }
          if (stat && stat.adImpressionsStudio > 0) {
            buckets.push({
              statDate: row.date,
              gameId: game.id,
              studioId: game.studioId,
              trafficSource: 'studio',
              impressions: stat.adImpressionsStudio,
            });
          }

          if (buckets.length > 0) {
            for (const allocated of apportionByImpressions(row.grossRevenueCents, buckets)) {
              addAllocated(allocated);
            }
          } else if (row.grossRevenueCents > 0) {
            addAllocated({
              statDate: row.date,
              gameId: game.id,
              studioId: game.studioId,
              trafficSource: 'portal',
              impressions: 0,
              grossCents: row.grossRevenueCents,
            });
          }
        } else {
          clearedDays.add(row.date);
          const dayGames = await tx
            .select({
              gameId: dailyGameStats.gameId,
              studioId: games.studioId,
              adImpressionsPortal: dailyGameStats.adImpressionsPortal,
              adImpressionsStudio: dailyGameStats.adImpressionsStudio,
            })
            .from(dailyGameStats)
            .innerJoin(games, eq(games.id, dailyGameStats.gameId))
            .innerJoin(studios, eq(studios.id, games.studioId))
            .where(eq(dailyGameStats.statDate, row.date));

          const buckets: ImpressionBucket[] = [];
          for (const entry of dayGames) {
            if (entry.adImpressionsPortal > 0) {
              buckets.push({
                statDate: row.date,
                gameId: entry.gameId,
                studioId: entry.studioId,
                trafficSource: 'portal',
                impressions: entry.adImpressionsPortal,
              });
            }
            if (entry.adImpressionsStudio > 0) {
              buckets.push({
                statDate: row.date,
                gameId: entry.gameId,
                studioId: entry.studioId,
                trafficSource: 'studio',
                impressions: entry.adImpressionsStudio,
              });
            }
          }

          if (buckets.length === 0) {
            if (dayGames.length > 0 && row.grossRevenueCents > 0) {
              const fallbackBuckets = dayGames.map((entry) => ({
                statDate: row.date,
                gameId: entry.gameId,
                studioId: entry.studioId,
                trafficSource: 'portal' as const,
                impressions: 1,
              }));
              for (const allocated of apportionByImpressions(row.grossRevenueCents, fallbackBuckets)) {
                addAllocated({ ...allocated, impressions: 0 });
              }
            } else if (row.grossRevenueCents > 0) {
              throw new Error(`No impressions or daily stats found for ${row.date}`);
            }
          } else {
            for (const allocated of apportionByImpressions(row.grossRevenueCents, buckets)) {
              addAllocated(allocated);
            }
          }
        }
      }

      for (const date of clearedDays) {
        await tx.delete(revenueAllocations).where(eq(revenueAllocations.statDate, date));
      }
      for (const gameDay of clearedGameDays) {
        const [statDate, gameId] = gameDay.split(':');
        if (!clearedDays.has(statDate)) {
          await tx.delete(revenueAllocations).where(and(eq(revenueAllocations.statDate, statDate), eq(revenueAllocations.gameId, gameId)));
        }
      }

      const toInsert: AllocatedRow[] = [...merged.values()].map((bucket) => {
        const shareBps = bucket.trafficSource === 'studio' ? STUDIO_SHARE_BPS : PORTAL_SHARE_BPS;
        const studioNetCents = bucket.trafficSource === 'studio'
          ? bucket.grossCents
          : Math.floor((bucket.grossCents * PORTAL_SHARE_BPS) / 10000);
        const portalNetCents = bucket.grossCents - studioNetCents;
        return {
          id: randomUUID(),
          importId,
          statDate: bucket.statDate,
          gameId: bucket.gameId,
          studioId: bucket.studioId,
          trafficSource: bucket.trafficSource,
          impressions: bucket.impressions,
          grossCents: bucket.grossCents,
          shareBps,
          studioNetCents,
          portalNetCents,
        };
      });

      if (toInsert.length > 0) {
        await tx
          .insert(revenueAllocations)
          .values(toInsert)
          .onConflictDoUpdate({
            target: [revenueAllocations.statDate, revenueAllocations.gameId, revenueAllocations.trafficSource],
            set: {
              importId: sql`excluded.import_id`,
              studioId: sql`excluded.studio_id`,
              impressions: sql`excluded.impressions`,
              grossCents: sql`excluded.gross_cents`,
              shareBps: sql`excluded.share_bps`,
              studioNetCents: sql`excluded.studio_net_cents`,
              portalNetCents: sql`excluded.portal_net_cents`,
            },
          });
      }

      await tx
        .update(revenueImports)
        .set({ status: 'completed', processedAt: new Date(), errorMessage: null })
        .where(eq(revenueImports.id, importId));

      return toInsert;
    });

    return { importId, status: 'completed', allocations };
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 500) : 'Revenue allocation failed';
    await db
      .update(revenueImports)
      .set({ status: 'failed', errorMessage: message })
      .where(eq(revenueImports.id, importId));
    throw error;
  }
}

export type RevenueWorkerOptions = {
  db: Database;
  redisUrl: string;
  queuePrefix?: string;
};

export function createRevenueWorker({ db, redisUrl, queuePrefix }: RevenueWorkerOptions) {
  const worker = new Worker<{ importId: string }>('revenue-allocations', async (job) => {
    const importId = job.data?.importId;
    if (typeof importId !== 'string' || !importId.trim()) {
      throw new Error('Invalid revenue allocation job');
    }
    return allocateRevenue(db, importId);
  }, {
    prefix: queuePrefix,
    connection: { url: redisUrl, maxRetriesPerRequest: null },
  });

  return { worker };
}
