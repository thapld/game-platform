import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { connectDatabase, databaseUrl } from '@gp/db';
import { users } from '@gp/db/auth';
import { categories, gameReports, games } from '@gp/db/catalog';
import {
  dailyGameStats, dropEventsPartition, ensureEventsPartition, events, revenueAllocations, revenueImports,
} from '@gp/db/events';
import { studios } from '@gp/db/studio';
import { Queue } from 'bullmq';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { allocateRevenue, createRevenueWorker } from '../src/revenue/allocate.js';
import { aggregateDailyStats, createStatsWorker } from '../src/stats/aggregate.js';

const dbUrl = databaseUrl();
const redisUrl = process.env.REDIS_URL ?? 'redis://127.0.0.1:56379';

test('aggregateDailyStats rolls up daily events accurately and createStatsWorker processes BullMQ jobs', async () => {
  const token = randomUUID().slice(0, 12);
  const prefix = `gp-stats-test-${token}`;
  const studioId = `w-studio-${token}`;
  const categoryId = `w-cat-${token}`;
  const game1Id = `w-game1-${token}`;
  const game2Id = `w-game2-${token}`;
  const userId = `w-user-${token}`;
  const statDate = '2026-06-10';
  const otherDate = '2026-06-11';

  const { db, close } = connectDatabase(dbUrl);
  const queue = new Queue<{ date?: string }>('daily-stats', {
    prefix,
    connection: { url: redisUrl, maxRetriesPerRequest: 1 },
  });
  const runtime = createStatsWorker({ db, redisUrl, queuePrefix: prefix });

  try {
    await runtime.worker.waitUntilReady();
    await queue.waitUntilReady();

    await db.insert(users).values({ id: userId, name: 'Player', username: userId, email: `${userId}@example.test` });
    await db.insert(studios).values({ id: studioId, name: 'Stats Studio', refCode: `ref-${token}`, status: 'approved' });
    await db.insert(categories).values({ id: categoryId, name: { en: 'Puzzle', vi: 'Giải đố' } });
    await db.insert(games).values([
      {
        id: game1Id, slug: game1Id, categoryId, studioId, studioName: 'Stats Studio',
        title: { en: 'Game 1', vi: 'Game 1' }, description: { en: 'D1', vi: 'D1' }, coverUrl: '',
      },
      {
        id: game2Id, slug: game2Id, categoryId, studioId, studioName: 'Stats Studio',
        title: { en: 'Game 2', vi: 'Game 2' }, description: { en: 'D2', vi: 'D2' }, coverUrl: '',
      },
    ]);

    const t0 = new Date(`${statDate}T12:00:00.000Z`);
    const tOther = new Date(`${otherDate}T12:00:00.000Z`);

    await db.insert(events).values([
      { id: randomUUID(), gameId: game1Id, userId, sessionId: 's1', eventType: 'loadingStart', trafficSource: 'portal', occurredAt: t0, eventDate: statDate },
      { id: randomUUID(), gameId: game1Id, userId, sessionId: 's1', eventType: 'loadingStop', trafficSource: 'portal', occurredAt: t0, eventDate: statDate },
      { id: randomUUID(), gameId: game1Id, userId, sessionId: 's1', eventType: 'gameplayStart', trafficSource: 'portal', occurredAt: t0, eventDate: statDate },
      { id: randomUUID(), gameId: game1Id, userId, sessionId: 's1', eventType: 'adImpression', trafficSource: 'portal', occurredAt: t0, eventDate: statDate },
      { id: randomUUID(), gameId: game1Id, sessionId: 's2', eventType: 'loadingStart', trafficSource: 'studio', refCode: `ref-${token}`, occurredAt: t0, eventDate: statDate },
      { id: randomUUID(), gameId: game1Id, sessionId: 's2', eventType: 'gameplayStart', trafficSource: 'studio', refCode: `ref-${token}`, occurredAt: t0, eventDate: statDate },
      { id: randomUUID(), gameId: game1Id, sessionId: 's2', eventType: 'adImpression', trafficSource: 'studio', refCode: `ref-${token}`, occurredAt: t0, eventDate: statDate },
      { id: randomUUID(), gameId: game1Id, sessionId: 's2', eventType: 'adImpression', trafficSource: 'studio', refCode: `ref-${token}`, occurredAt: t0, eventDate: statDate },
      { id: randomUUID(), gameId: game1Id, sessionId: 's2', eventType: 'happytime', trafficSource: 'studio', refCode: `ref-${token}`, occurredAt: t0, eventDate: statDate },
      // Game 2 on same date
      { id: randomUUID(), gameId: game2Id, sessionId: 's3', eventType: 'gameplayStart', trafficSource: 'portal', occurredAt: t0, eventDate: statDate },
      { id: randomUUID(), gameId: game2Id, sessionId: 's3', eventType: 'adImpression', trafficSource: 'portal', occurredAt: t0, eventDate: statDate },
      // Different date — must not be included in statDate rollup
      { id: randomUUID(), gameId: game1Id, sessionId: 's4', eventType: 'gameplayStart', trafficSource: 'portal', occurredAt: tOther, eventDate: otherDate },
    ]);

    const result = await aggregateDailyStats(db, statDate, [game1Id, game2Id]);
    assert.equal(result.statDate, statDate);
    assert.equal(result.gamesUpdated, 2);

    const [g1] = await db.select().from(dailyGameStats).where(and(eq(dailyGameStats.statDate, statDate), eq(dailyGameStats.gameId, game1Id)));
    assert.ok(g1);
    assert.equal(g1.plays, 2);
    assert.equal(g1.playsPortal, 1);
    assert.equal(g1.playsStudio, 1);
    assert.equal(g1.uniquePlayers, 2);
    assert.equal(g1.loadsStarted, 2);
    assert.equal(g1.loadsSucceeded, 1);
    assert.equal(g1.happytimeCount, 1);
    assert.equal(g1.adImpressionsPortal, 1);
    assert.equal(g1.adImpressionsStudio, 2);

    // Verify BullMQ worker processes daily-stats job for otherDate
    await queue.add('rollup', { date: otherDate }, { jobId: `rollup-${token}` });
    let rolledRow;
    for (let i = 0; i < 50; i += 1) {
      const [found] = await db.select().from(dailyGameStats).where(and(eq(dailyGameStats.statDate, otherDate), eq(dailyGameStats.gameId, game1Id)));
      if (found) {
        rolledRow = found;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(rolledRow);
    assert.equal(rolledRow.plays, 1);
  } finally {
    await runtime.worker.close();
    await queue.obliterate({ force: true }).catch(() => {});
    await queue.close();
    await db.delete(games).where(inArray(games.id, [game1Id, game2Id])).catch(() => {});
    await db.delete(categories).where(eq(categories.id, categoryId)).catch(() => {});
    await db.delete(studios).where(eq(studios.id, studioId)).catch(() => {});
    await db.delete(users).where(eq(users.id, userId)).catch(() => {});
    await close();
  }
});

test('allocateRevenue distributes CSV revenue proportionally with 50/50 portal vs 100% studio split', async () => {
  const token = randomUUID().slice(0, 12);
  const prefix = `gp-rev-test-${token}`;
  const studioAId = `r-studio-a-${token}`;
  const studioBId = `r-studio-b-${token}`;
  const categoryId = `r-cat-${token}`;
  const gameAId = `r-game-a-${token}`;
  const gameBId = `r-game-b-${token}`;
  const dayHash = parseInt(token.slice(0, 4), 16) % 365;
  const baseDate = new Date(Date.UTC(2031, 0, 1 + dayHash * 2));
  const statDate = baseDate.toISOString().slice(0, 10);
  const perGameDate = new Date(baseDate.getTime() + 86_400_000).toISOString().slice(0, 10);
  const importPortalId = `imp-portal-${token}`;
  const importGameId = `imp-game-${token}`;
  const badImportId = `imp-bad-${token}`;

  const { db, close } = connectDatabase(dbUrl);
  const queue = new Queue<{ importId: string }>('revenue-allocations', {
    prefix,
    connection: { url: redisUrl, maxRetriesPerRequest: 1 },
  });
  const runtime = createRevenueWorker({ db, redisUrl, queuePrefix: prefix });

  try {
    await runtime.worker.waitUntilReady();
    await queue.waitUntilReady();

    await db.insert(studios).values([
      { id: studioAId, name: 'Studio A', refCode: `ref-a-${token}`, status: 'approved' },
      { id: studioBId, name: 'Studio B', refCode: `ref-b-${token}`, status: 'approved' },
    ]);
    await db.insert(categories).values({ id: categoryId, name: { en: 'Arcade', vi: 'Arcade' } });
    await db.insert(games).values([
      {
        id: gameAId, slug: gameAId, categoryId, studioId: studioAId, studioName: 'Studio A',
        title: { en: 'Game A', vi: 'Game A' }, description: { en: 'A', vi: 'A' }, coverUrl: '',
      },
      {
        id: gameBId, slug: gameBId, categoryId, studioId: studioBId, studioName: 'Studio B',
        title: { en: 'Game B', vi: 'Game B' }, description: { en: 'B', vi: 'B' }, coverUrl: '',
      },
    ]);

    // Total on statDate: Game A (300 portal, 100 studio), Game B (100 portal, 0 studio) => 500 impressions
    await db.insert(dailyGameStats).values([
      { statDate, gameId: gameAId, adImpressionsPortal: 300, adImpressionsStudio: 100 },
      { statDate, gameId: gameBId, adImpressionsPortal: 100, adImpressionsStudio: 0 },
      // Equal 1/1/1 split test on perGameDate for rounding remainder check (1000 cents across 300 vs 600 vs ...)
      { statDate: perGameDate, gameId: gameAId, adImpressionsPortal: 1, adImpressionsStudio: 2 },
    ]);

    await db.insert(revenueImports).values([
      {
        id: importPortalId,
        filename: 'portal.csv',
        csvContent: `date,gross_revenue_cents\n${statDate},10000`,
        rows: [{ date: statDate, grossRevenueCents: 10000 }],
        status: 'pending',
        rowCount: 1,
        totalGrossCents: 10000,
      },
      {
        id: importGameId,
        filename: 'per-game.csv',
        csvContent: `date,game_id,gross_revenue_cents\n${perGameDate},${gameAId},1000`,
        rows: [{ date: perGameDate, gameId: gameAId, grossRevenueCents: 1000 }],
        status: 'pending',
        rowCount: 1,
        totalGrossCents: 1000,
      },
      {
        id: badImportId,
        filename: 'bad.csv',
        csvContent: `date,game_id,gross_revenue_cents\n${perGameDate},missing-${token},500`,
        rows: [{ date: perGameDate, gameId: `missing-${token}`, grossRevenueCents: 500 }],
        status: 'pending',
        rowCount: 1,
        totalGrossCents: 500,
      },
    ]);

    const res = await allocateRevenue(db, importPortalId);
    assert.equal(res.status, 'completed');
    assert.equal(res.allocations.length, 3);

    const aPortal = res.allocations.find((a) => a.gameId === gameAId && a.trafficSource === 'portal')!;
    const aStudio = res.allocations.find((a) => a.gameId === gameAId && a.trafficSource === 'studio')!;
    const bPortal = res.allocations.find((a) => a.gameId === gameBId && a.trafficSource === 'portal')!;

    assert.equal(aPortal.grossCents, 6000);
    assert.equal(aPortal.shareBps, 5000);
    assert.equal(aPortal.studioNetCents, 3000);
    assert.equal(aPortal.portalNetCents, 3000);

    assert.equal(aStudio.grossCents, 2000);
    assert.equal(aStudio.shareBps, 10000);
    assert.equal(aStudio.studioNetCents, 2000);
    assert.equal(aStudio.portalNetCents, 0);

    assert.equal(bPortal.grossCents, 2000);
    assert.equal(bPortal.shareBps, 5000);
    assert.equal(bPortal.studioNetCents, 1000);
    assert.equal(bPortal.portalNetCents, 1000);

    // Enqueue per-game import through BullMQ worker and verify exact remainder allocation (333 portal, 667 studio)
    await queue.add('allocate', { importId: importGameId }, { jobId: importGameId });
    let completedImport;
    for (let i = 0; i < 50; i += 1) {
      const [row] = await db.select().from(revenueImports).where(eq(revenueImports.id, importGameId));
      if (row?.status === 'completed') {
        completedImport = row;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(completedImport);

    const gameAllocs = await db.select().from(revenueAllocations).where(eq(revenueAllocations.importId, importGameId));
    assert.equal(gameAllocs.reduce((sum, r) => sum + r.grossCents, 0), 1000);
    const pRow = gameAllocs.find((r) => r.trafficSource === 'portal')!;
    const sRow = gameAllocs.find((r) => r.trafficSource === 'studio')!;
    assert.equal(pRow.grossCents, 333);
    assert.equal(pRow.studioNetCents, 166);
    assert.equal(pRow.portalNetCents, 167);
    assert.equal(sRow.grossCents, 667);
    assert.equal(sRow.studioNetCents, 667);
    assert.equal(sRow.portalNetCents, 0);

    await assert.rejects(() => allocateRevenue(db, badImportId), /Unknown game_id/);
    const [failedImport] = await db.select().from(revenueImports).where(eq(revenueImports.id, badImportId));
    assert.equal(failedImport.status, 'failed');
    assert.ok(failedImport.errorMessage);

    // #6: Date-only revenue CSV on a day with zero impressions must not succeed silently with zero allocations
    const zeroDate = new Date(baseDate.getTime() + 172_800_000).toISOString().slice(0, 10);
    const zeroImpId = `imp-zero-${token}`;
    await db.insert(revenueImports).values({
      id: zeroImpId,
      filename: 'zero.csv',
      csvContent: `date,gross_revenue_cents\n${zeroDate},5000`,
      rows: [{ date: zeroDate, grossRevenueCents: 5000 }],
      status: 'pending',
      rowCount: 1,
      totalGrossCents: 5000,
    });
    await assert.rejects(() => allocateRevenue(db, zeroImpId), /No impressions|daily stats/i);
    const [zeroRow] = await db.select().from(revenueImports).where(eq(revenueImports.id, zeroImpId));
    assert.equal(zeroRow.status, 'failed');

    // #7: Re-importing the same day replaces prior allocations instead of doubling revenue
    const dupImportId = `imp-dup-${token}`;
    await db.insert(revenueImports).values({
      id: dupImportId,
      filename: 'portal-reimport.csv',
      csvContent: `date,gross_revenue_cents\n${statDate},10000`,
      rows: [{ date: statDate, grossRevenueCents: 10000 }],
      status: 'pending',
      rowCount: 1,
      totalGrossCents: 10000,
    });
    await allocateRevenue(db, dupImportId);
    const dayAllocs = await db.select().from(revenueAllocations).where(eq(revenueAllocations.statDate, statDate));
    assert.equal(dayAllocs.length, 3);
    assert.equal(dayAllocs.reduce((sum, r) => sum + r.grossCents, 0), 10000);
    await db.delete(revenueImports).where(inArray(revenueImports.id, [zeroImpId, dupImportId])).catch(() => {});
  } finally {
    await runtime.worker.close();
    await queue.obliterate({ force: true }).catch(() => {});
    await queue.close();
    await db.delete(revenueImports).where(inArray(revenueImports.id, [importPortalId, importGameId, badImportId])).catch(() => {});
    await db.delete(games).where(inArray(games.id, [gameAId, gameBId])).catch(() => {});
    await db.delete(categories).where(eq(categories.id, categoryId)).catch(() => {});
    await db.delete(studios).where(inArray(studios.id, [studioAId, studioBId])).catch(() => {});
    await close();
  }
});

test('account purge deletes only accounts past their 30-day retention period', async () => {
  const { db, close } = connectDatabase(dbUrl);
  const [expired, recent, active] = [randomUUID(), randomUUID(), randomUUID()];
  const prefix = `gp-purge-test-${expired}`;
  const runtime = createStatsWorker({ db, redisUrl, queuePrefix: prefix });
  const queue = new Queue('daily-stats', { prefix, connection: { url: redisUrl, maxRetriesPerRequest: 1 } });
  try {
    await db.insert(users).values([expired, recent, active].map((id, index) => ({
      id, username: id, name: id, email: `${id}@example.test`,
      deletedAt: index === 0 ? new Date(Date.now() - 31 * 86_400_000) : index === 1 ? new Date() : null,
    })));
    const completed = new Promise<void>((resolve, reject) => {
      runtime.worker.once('completed', () => resolve());
      runtime.worker.once('failed', (_job, error) => reject(error));
    });
    await queue.add('purge-accounts', {});
    await completed;
    const existing = await db.select({ id: users.id }).from(users).where(inArray(users.id, [expired, recent, active]));
    assert.deepEqual(existing.map(({ id }) => id).sort(), [recent, active].sort());
  } finally {
    await runtime.worker.close();
    await queue.obliterate({ force: true });
    await queue.close();
    await db.delete(users).where(inArray(users.id, [expired, recent, active]));
    await close();
  }
});

test('catalog trends weight recent plays and assign hot and new badges', async () => {
  const { db, close } = connectDatabase(dbUrl);
  const { TransactionRollbackError } = await import('drizzle-orm');
  const { ensureEventsPartition } = await import('@gp/db/events');
  const { refreshCatalogTrends } = await import('../src/stats/trending.js');
  const now = new Date('2025-12-04T12:00:00Z');
  const recent = new Date('2025-12-04T06:00:00Z');
  const older = new Date('2025-11-29T12:00:00Z');
  const [categoryId, hot, fresh] = [randomUUID(), randomUUID(), randomUUID()];
  try {
    await ensureEventsPartition(db, '2025-12-04');
    await ensureEventsPartition(db, '2025-11-29');
    await assert.rejects(db.transaction(async (tx) => {
      const name = { en: 'Trend test', vi: 'Kiểm tra xu hướng' };
      await tx.insert(categories).values({ id: categoryId, name });
      await tx.insert(games).values([hot, fresh].map((id) => ({
        id, slug: id, title: name, description: name, categoryId, studioId: 'trend-studio', coverUrl: '',
        status: 'published' as const, firstPublishedAt: recent,
      })));
      await tx.insert(events).values([
        { id: randomUUID(), gameId: hot, eventType: 'gameplayStart', occurredAt: recent, eventDate: '2025-12-04' },
        { id: randomUUID(), gameId: fresh, eventType: 'gameplayStart', occurredAt: older, eventDate: '2025-11-29' },
      ]);
      await refreshCatalogTrends(tx, now);
      const result = await tx.select({ id: games.id, badge: games.badge, score: games.trendingScore }).from(games)
        .where(inArray(games.id, [hot, fresh]));
      assert.deepEqual(result.find(({ id }) => id === hot), { id: hot, badge: 'hot', score: 7 });
      assert.deepEqual(result.find(({ id }) => id === fresh), { id: fresh, badge: 'new', score: 2 });
      tx.rollback();
    }), TransactionRollbackError);
  } finally {
    await close();
  }
});

test('purge-accounts does not deadlock (40P01) with concurrent ensureEventsPartition', async () => {
  const token = randomUUID().slice(0, 12);
  const prefix = `gp-purge-ddl-${token}`;
  const expiredUserId = `p-user-${token}`;
  const studioId = `p-studio-${token}`;
  const categoryId = `p-cat-${token}`;
  const gameId = `p-game-${token}`;
  const reportId = `p-report-${token}`;
  const eventId = randomUUID();
  const eventDate = '2026-06-10';
  const dayOffset = parseInt(token.slice(0, 4), 16) % 3650;
  const futureDate = new Date(Date.UTC(2095, 0, 1 + dayOffset)).toISOString().slice(0, 10);

  const { db, close } = connectDatabase(dbUrl);
  const runtime = createStatsWorker({ db, redisUrl, queuePrefix: prefix });
  const queue = new Queue('daily-stats', { prefix, connection: { url: redisUrl, maxRetriesPerRequest: 1 } });

  let releaseBlocker!: () => void;
  const blockerReleased = new Promise<void>((resolve) => {
    releaseBlocker = resolve;
  });
  let blockerReady!: () => void;
  const blockerLocked = new Promise<void>((resolve) => {
    blockerReady = resolve;
  });
  let blockerTx: Promise<void> | undefined;

  try {
    await runtime.worker.waitUntilReady();
    await queue.waitUntilReady();
    await dropEventsPartition(db, futureDate);
    await ensureEventsPartition(db, eventDate);

    await db.insert(users).values({
      id: expiredUserId,
      name: 'Expired',
      username: expiredUserId,
      email: `${expiredUserId}@example.test`,
      deletedAt: new Date(Date.now() - 31 * 86_400_000),
    });
    await db.insert(studios).values({ id: studioId, name: 'Purge Studio', refCode: `ref-${token}`, status: 'approved' });
    await db.insert(categories).values({ id: categoryId, name: { en: 'Puzzle', vi: 'Puzzle' } });
    await db.insert(games).values({
      id: gameId,
      slug: gameId,
      categoryId,
      studioId,
      studioName: 'Purge Studio',
      title: { en: 'Purge Game', vi: 'Purge Game' },
      description: { en: 'D', vi: 'D' },
      coverUrl: '',
    });
    await db.insert(events).values({
      id: eventId,
      gameId,
      userId: expiredUserId,
      sessionId: `s-${token}`,
      eventType: 'gameplayStart',
      trafficSource: 'portal',
      occurredAt: new Date(`${eventDate}T12:00:00.000Z`),
      eventDate,
    });
    await db.insert(gameReports).values({
      id: reportId,
      gameId,
      userId: expiredUserId,
      detail: 'purge concurrency test',
    });

    // Hold a row lock on the expired user's game_reports row so purge-accounts pauses
    // deterministically right after `DELETE FROM events` and before `DELETE FROM users`.
    blockerTx = db.transaction(async (tx) => {
      await tx.execute(sql`SELECT id FROM ${gameReports} WHERE id = ${reportId} FOR UPDATE`);
      blockerReady();
      await blockerReleased;
    });
    await blockerLocked;

    const workerDone = new Promise<void>((resolve, reject) => {
      runtime.worker.once('completed', () => resolve());
      runtime.worker.once('failed', (_job, error) => reject(error));
    });
    await queue.add('purge-accounts', {});

    // Wait until purge-accounts holds RowExclusiveLock on events and is blocked on game_reports.
    let pausedAfterEventsDelete = false;
    for (let i = 0; i < 100; i += 1) {
      const rows = (await db.execute(sql`
        SELECT 1
        FROM pg_locks l_ev
        JOIN pg_locks l_gr ON l_gr.pid = l_ev.pid
        JOIN pg_locks l_wait ON l_wait.pid = l_ev.pid
        WHERE l_ev.relation = 'events'::regclass
          AND l_ev.mode = 'RowExclusiveLock'
          AND l_ev.granted = true
          AND l_gr.relation = 'game_reports'::regclass
          AND l_gr.mode = 'RowExclusiveLock'
          AND l_gr.granted = true
          AND l_wait.granted = false
        LIMIT 1
      `)) as Array<unknown>;
      if (rows.length > 0) {
        pausedAfterEventsDelete = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(pausedAfterEventsDelete, true, 'purge-accounts did not pause on game_reports after deleting events');

    // Start ensureEventsPartition for a fresh partition while purge-accounts is paused.
    const ensurePromise = ensureEventsPartition(db, futureDate);
    for (let i = 0; i < 50; i += 1) {
      const waiting = (await db.execute(sql`
        SELECT 1
        FROM pg_locks
        WHERE relation IN ('users'::regclass, 'events'::regclass)
          AND granted = false
        LIMIT 1
      `)) as Array<unknown>;
      if (waiting.length > 0) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    releaseBlocker();
    await blockerTx;
    const [, createdPartition] = await Promise.all([workerDone, ensurePromise]);
    assert.equal(createdPartition, `events_${futureDate.replaceAll('-', '')}`);

    const remainingUsers = await db.select({ id: users.id }).from(users).where(eq(users.id, expiredUserId));
    assert.equal(remainingUsers.length, 0);
  } finally {
    releaseBlocker();
    await blockerTx?.catch(() => {});
    await runtime.worker.close();
    await queue.obliterate({ force: true }).catch(() => {});
    await queue.close();
    await db.delete(events).where(eq(events.id, eventId)).catch(() => {});
    await db.delete(gameReports).where(eq(gameReports.id, reportId)).catch(() => {});
    await db.delete(games).where(eq(games.id, gameId)).catch(() => {});
    await db.delete(categories).where(eq(categories.id, categoryId)).catch(() => {});
    await db.delete(studios).where(eq(studios.id, studioId)).catch(() => {});
    await db.delete(users).where(eq(users.id, expiredUserId)).catch(() => {});
    await dropEventsPartition(db, futureDate).catch(() => {});
    await close();
  }
});

test('catalog-trends does not deadlock (40P01) with concurrent ensure_events_partition', async () => {
  const token = randomUUID().slice(0, 12);
  const prefix = `gp-trend-ddl-${token}`;
  const dayOffset = parseInt(token.slice(0, 4), 16) % 3650;
  const futureDate = new Date(Date.UTC(2096, 0, 1 + dayOffset)).toISOString().slice(0, 10);

  const { db, close } = connectDatabase(dbUrl);
  const runtime = createStatsWorker({ db, redisUrl, queuePrefix: prefix });
  const queue = new Queue('daily-stats', { prefix, connection: { url: redisUrl, maxRetriesPerRequest: 1 } });

  let lockedGames!: () => void;
  const gamesLocked = new Promise<void>((resolve) => {
    lockedGames = resolve;
  });
  let partitionTx: Promise<string | undefined> | undefined;

  try {
    await runtime.worker.waitUntilReady();
    await queue.waitUntilReady();
    await dropEventsPartition(db, futureDate);

    // Hold the canonical advisory lock + ShareRowExclusiveLock on users, games (matching
    // ensure_events_partition's pre-DDL state) until catalog-trends blocks on games, then create.
    partitionTx = db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended('gp.events_partition', 0))`);
      await tx.execute(sql`LOCK TABLE ${users}, ${games} IN SHARE ROW EXCLUSIVE MODE`);
      lockedGames();
      let blockedOnGames = false;
      for (let i = 0; i < 100; i += 1) {
        const rows = (await db.execute(sql`
          SELECT 1
          FROM pg_locks
          WHERE relation = 'games'::regclass
            AND mode = 'RowExclusiveLock'
            AND granted = false
          LIMIT 1
        `)) as Array<unknown>;
        if (rows.length > 0) {
          blockedOnGames = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.equal(blockedOnGames, true, 'catalog-trends did not block on games table lock');
      const [row] = (await tx.execute(sql`SELECT ensure_events_partition(${futureDate}::date) AS "name"`)) as unknown as Array<{ name: string }>;
      return row?.name;
    });

    await gamesLocked;

    const workerDone = new Promise<void>((resolve, reject) => {
      runtime.worker.once('completed', () => resolve());
      runtime.worker.once('failed', (_job, error) => reject(error));
    });
    await queue.add('catalog-trends', {});

    const [createdPartition] = await Promise.all([partitionTx, workerDone]);
    assert.equal(createdPartition, `events_${futureDate.replaceAll('-', '')}`);
  } finally {
    await partitionTx?.catch(() => {});
    await runtime.worker.close();
    await queue.obliterate({ force: true }).catch(() => {});
    await queue.close();
    await dropEventsPartition(db, futureDate).catch(() => {});
    await close();
  }
});

test('catalog-trends does not deadlock (40P01) with concurrent FOR NO KEY UPDATE -> UPDATE games', async () => {
  const token = randomUUID().slice(0, 12);
  const prefix = `gp-trend-qa-${token}`;
  const studioId = `w-qa-studio-${token}`;
  const categoryId = `w-qa-cat-${token}`;
  const gameId = `w-qa-game-${token}`;

  const { db, close } = connectDatabase(dbUrl);
  const runtime = createStatsWorker({ db, redisUrl, queuePrefix: prefix });
  const queue = new Queue('daily-stats', { prefix, connection: { url: redisUrl, maxRetriesPerRequest: 1 } });

  let lockedRow!: () => void;
  const rowLocked = new Promise<void>((resolve) => {
    lockedRow = resolve;
  });
  let qaTx: Promise<void> | undefined;

  try {
    await runtime.worker.waitUntilReady();
    await queue.waitUntilReady();

    await db.insert(studios).values({ id: studioId, name: 'QA Studio', refCode: `ref-${token}`, status: 'approved' });
    await db.insert(categories).values({ id: categoryId, name: { en: 'Puzzle', vi: 'Giải đố' } });
    await db.insert(games).values({
      id: gameId,
      slug: gameId,
      categoryId,
      studioId,
      studioName: 'QA Studio',
      title: { en: 'QA Game', vi: 'QA Game' },
      description: { en: 'D', vi: 'D' },
      coverUrl: '',
      status: 'published',
      firstPublishedAt: new Date(),
    });

    // Simulate QA/Admin review/curation transaction: FOR NO KEY UPDATE on games,
    // wait until catalog-trends blocks on the row lock, then UPDATE games.
    qaTx = db.transaction(async (tx) => {
      const [{ pid }] = (await tx.execute(sql`SELECT pg_backend_pid() AS "pid"`)) as unknown as Array<{ pid: number }>;
      await tx.execute(sql`SELECT id FROM ${games} WHERE id = ${gameId} FOR NO KEY UPDATE`);
      lockedRow();

      let blockedOnRow = false;
      for (let i = 0; i < 100; i += 1) {
        const rows = (await db.execute(sql`
          SELECT 1
          FROM pg_locks waiting
          JOIN pg_locks holder
            ON holder.locktype = 'transactionid'
           AND holder.transactionid = waiting.transactionid
           AND holder.granted = true
          WHERE holder.pid = ${pid}
            AND waiting.granted = false
          LIMIT 1
        `)) as Array<unknown>;
        if (rows.length > 0) {
          blockedOnRow = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.equal(blockedOnRow, true, 'catalog-trends did not block on games row lock');

      await tx.execute(sql`UPDATE ${games} SET updated_at = now() WHERE id = ${gameId}`);
    });

    await rowLocked;

    const workerDone = new Promise<void>((resolve, reject) => {
      runtime.worker.once('completed', () => resolve());
      runtime.worker.once('failed', (_job, error) => reject(error));
    });
    await queue.add('catalog-trends', {});

    await Promise.all([qaTx, workerDone]);
  } finally {
    await qaTx?.catch(() => {});
    await runtime.worker.close();
    await queue.obliterate({ force: true }).catch(() => {});
    await queue.close();
    await db.delete(games).where(eq(games.id, gameId)).catch(() => {});
    await db.delete(categories).where(eq(categories.id, categoryId)).catch(() => {});
    await db.delete(studios).where(eq(studios.id, studioId)).catch(() => {});
    await close();
  }
});
