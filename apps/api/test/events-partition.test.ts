import { randomInt, randomUUID } from 'node:crypto';
import { connectDatabase, databaseUrl } from '@gp/db';
import { users } from '@gp/db/auth';
import { categories, games } from '@gp/db/catalog';
import { dropEventsPartition, ensureEventsPartition, events } from '@gp/db/events';
import { studios } from '@gp/db/studio';
import { eq, inArray, sql } from 'drizzle-orm';
import Fastify from 'fastify';
import { afterAll, expect, test } from 'vitest';
import { eventsRoutes } from '../src/events/routes.js';

const { db, close } = connectDatabase(databaseUrl());

afterAll(async () => {
  await close();
});

async function waitForBlockedLockOn(table: string) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const rows = (await db.execute(sql`
      SELECT count(*)::int AS "waiting" FROM pg_locks l JOIN pg_class c ON c.oid = l.relation
      WHERE NOT l.granted AND c.relname = ${table}
    `)) as unknown as Array<{ waiting: number }>;
    if ((rows[0]?.waiting ?? 0) > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`no session ever waited for a lock on ${table}`);
}

test('creating an events partition while a user delete is in flight does not deadlock', async () => {
  // A date no other test or the migration pre-creates, so the partition is always new.
  const day = new Date(Date.UTC(2150 + randomInt(50), randomInt(12), 1 + randomInt(28)));
  const partitionName = `events_${day.toISOString().slice(0, 10).replaceAll('-', '')}`;
  let lockedUsers!: () => void;
  const usersLocked = new Promise<void>((resolve) => { lockedUsers = resolve; });

  try {
    // Same lock order as `DELETE FROM users` cascading into `events`: users first, then events.
    const deleter = db.transaction(async (tx) => {
      await tx.execute(sql`LOCK TABLE ${users} IN ROW EXCLUSIVE MODE`);
      lockedUsers();
      await waitForBlockedLockOn('users');
      await tx.execute(sql`LOCK TABLE ${events} IN ROW EXCLUSIVE MODE`);
    });
    await usersLocked;
    const creator = ensureEventsPartition(db, day);

    const [deleted, created] = await Promise.allSettled([deleter, creator]);
    expect(deleted).toEqual({ status: 'fulfilled', value: undefined });
    expect(created).toEqual({ status: 'fulfilled', value: partitionName });
    const [row] = (await db.execute(
      sql`SELECT to_regclass(${`public.${partitionName}`})::text AS "name"`,
    )) as unknown as Array<{ name: string | null }>;
    expect(row?.name).toBe(partitionName);
  } finally {
    await dropEventsPartition(db, day);
  }
});

test('ensuring an existing partition is a no-op that returns its name', async () => {
  const today = new Date().toISOString().slice(0, 10);
  const name = await ensureEventsPartition(db, today);
  expect(name).toBe(`events_${today.replaceAll('-', '')}`);
  expect(await ensureEventsPartition(db, today)).toBe(name);
});

test('concurrent direct SQL ensure_events_partition calls do not deadlock', async () => {
  const year = 2200 + randomInt(40);
  const month = 1 + randomInt(12);
  const dates = Array.from({ length: 6 }, (_, i) => {
    const d = new Date(Date.UTC(year, month - 1, 1 + i));
    return d.toISOString().slice(0, 10);
  });
  const expectedNames = dates.map((d) => `events_${d.replaceAll('-', '')}`);

  const calls = dates.flatMap((d) => [
    db.execute(sql`SELECT ensure_events_partition(${d}::date) AS "name"`),
    db.execute(sql`SELECT ensure_events_partition(${d}::date) AS "name"`),
  ]);

  try {
    const results = (await Promise.all(calls)) as unknown as Array<Array<{ name: string }>>;
    expect(results.map((rows) => rows[0]?.name)).toEqual(expectedNames.flatMap((n) => [n, n]));

    const childRows = (await db.execute(sql`
      SELECT c.relname
      FROM pg_inherits i
      JOIN pg_class p ON p.oid = i.inhparent
      JOIN pg_class c ON c.oid = i.inhrelid
      WHERE p.relname = 'events'
        AND c.relname = ANY(${sql.raw(`ARRAY[${expectedNames.map((n) => `'${n}'`).join(', ')}]::text[]`)})
    `)) as unknown as Array<{ relname: string }>;
    expect(childRows.map((r) => r.relname).sort()).toEqual([...expectedNames].sort());
  } finally {
    await Promise.allSettled(calls);
    for (const d of dates) {
      await dropEventsPartition(db, d);
    }
  }
});

test('parallel ensureEventsPartition and dropEventsPartition contention does not deadlock', async () => {
  const year = 2250 + randomInt(40);
  const month = 1 + randomInt(12);
  const preCreatedDates = Array.from({ length: 4 }, (_, i) =>
    new Date(Date.UTC(year, month - 1, 1 + i)).toISOString().slice(0, 10),
  );
  const freshDates = Array.from({ length: 4 }, (_, i) =>
    new Date(Date.UTC(year, month - 1, 10 + i)).toISOString().slice(0, 10),
  );

  for (const d of preCreatedDates) {
    await ensureEventsPartition(db, d);
  }

  const ops = [
    ...freshDates.map((d) => ensureEventsPartition(db, d)),
    ...preCreatedDates.map((d) => dropEventsPartition(db, d)),
  ];

  try {
    const settled = await Promise.allSettled(ops);
    expect(settled.filter((r) => r.status === 'rejected')).toEqual([]);

    const allNames = [...preCreatedDates, ...freshDates].map((d) => `events_${d.replaceAll('-', '')}`);
    const catalogRows = (await db.execute(sql`
      SELECT c.relname
      FROM pg_inherits i
      JOIN pg_class p ON p.oid = i.inhparent
      JOIN pg_class c ON c.oid = i.inhrelid
      WHERE p.relname = 'events'
        AND c.relname = ANY(${sql.raw(`ARRAY[${allNames.map((n) => `'${n}'`).join(', ')}]::text[]`)})
    `)) as unknown as Array<{ relname: string }>;
    expect(catalogRows.map((r) => r.relname).sort()).toEqual(
      freshDates.map((d) => `events_${d.replaceAll('-', '')}`).sort(),
    );
  } finally {
    await Promise.allSettled(ops);
    for (const d of [...preCreatedDates, ...freshDates]) {
      await dropEventsPartition(db, d);
    }
  }
});

test('concurrent ensureEventsPartition migrates rows from events_default without deadlock or loss', async () => {
  const token = randomUUID().slice(0, 12);
  const studioId = `ep-studio-${token}`;
  const categoryId = `ep-cat-${token}`;
  const gameId = `ep-game-${token}`;
  const eventId = randomUUID();
  const year = 2300 + randomInt(40);
  const month = 1 + randomInt(12);
  const targetDate = new Date(Date.UTC(year, month - 1, 15)).toISOString().slice(0, 10);
  const adjacentDate = new Date(Date.UTC(year, month - 1, 16)).toISOString().slice(0, 10);
  const partitionName = `events_${targetDate.replaceAll('-', '')}`;

  await db.insert(studios).values({ id: studioId, name: 'Partition Studio', refCode: `ep-ref-${token}`, status: 'approved' });
  await db.insert(categories).values({ id: categoryId, name: { en: 'Action', vi: 'Hành động' } });
  await db.insert(games).values({
    id: gameId,
    slug: gameId,
    categoryId,
    studioId,
    studioName: 'Partition Studio',
    status: 'published',
    title: { en: 'Partition Game', vi: 'Partition Game' },
    description: { en: 'Test', vi: 'Test' },
    coverUrl: '',
  });

  await dropEventsPartition(db, targetDate);
  await dropEventsPartition(db, adjacentDate);

  const concurrentCalls: Promise<string>[] = [];
  try {
    await db.insert(events).values({
      id: eventId,
      gameId,
      eventType: 'launch',
      trafficSource: 'portal',
      occurredAt: new Date(`${targetDate}T12:00:00.000Z`),
      eventDate: targetDate,
    });

    const beforeDefault = (await db.execute(
      sql`SELECT count(*)::int AS cnt FROM events_default WHERE id = ${eventId} AND event_date = ${targetDate}::date`,
    )) as unknown as Array<{ cnt: number }>;
    expect(beforeDefault[0]?.cnt).toBe(1);

    concurrentCalls.push(
      ensureEventsPartition(db, targetDate),
      ensureEventsPartition(db, targetDate),
      ensureEventsPartition(db, adjacentDate),
      ensureEventsPartition(db, adjacentDate),
    );
    const results = await Promise.all(concurrentCalls);
    expect(results).toEqual([
      partitionName,
      partitionName,
      `events_${adjacentDate.replaceAll('-', '')}`,
      `events_${adjacentDate.replaceAll('-', '')}`,
    ]);

    const inPartition = (await db.execute(
      sql.raw(`SELECT count(*)::int AS cnt FROM "public"."${partitionName}" WHERE id = '${eventId}'`),
    )) as unknown as Array<{ cnt: number }>;
    expect(inPartition[0]?.cnt).toBe(1);

    const remainingDefault = (await db.execute(
      sql`SELECT count(*)::int AS cnt FROM events_default WHERE event_date = ${targetDate}::date`,
    )) as unknown as Array<{ cnt: number }>;
    expect(remainingDefault[0]?.cnt).toBe(0);
  } finally {
    await Promise.allSettled(concurrentCalls);
    await db.delete(events).where(eq(events.id, eventId)).catch(() => {});
    await dropEventsPartition(db, targetDate);
    await dropEventsPartition(db, adjacentDate);
    await db.delete(games).where(eq(games.id, gameId)).catch(() => {});
    await db.delete(categories).where(eq(categories.id, categoryId)).catch(() => {});
    await db.delete(studios).where(eq(studios.id, studioId)).catch(() => {});
  }
});

test('POST /api/events coalesces in-flight partition creation and never caches failures', async () => {
  const token = randomUUID().slice(0, 12);
  const studioId = `coal-studio-${token}`;
  const categoryId = `coal-cat-${token}`;
  const gameId = `coal-game-${token}`;
  const origin = 'https://portal.example';

  await db.insert(studios).values({ id: studioId, name: 'Coalesce Studio', refCode: `coal-ref-${token}`, status: 'approved' });
  await db.insert(categories).values({ id: categoryId, name: { en: 'Action', vi: 'Hành động' } });
  await db.insert(games).values({
    id: gameId,
    slug: gameId,
    categoryId,
    studioId,
    studioName: 'Coalesce Studio',
    status: 'published',
    title: { en: 'Coalesce Game', vi: 'Coalesce Game' },
    description: { en: 'Test', vi: 'Test' },
    coverUrl: '',
  });

  let ensureExecCount = 0;
  let shouldFailNextEnsure = true;
  const wrappedDb = new Proxy(db, {
    get(target, prop, receiver) {
      if (prop === 'execute') {
        return async (query: Parameters<typeof db.execute>[0]) => {
          if (JSON.stringify(query).includes('ensure_events_partition')) {
            ensureExecCount += 1;
            await new Promise((resolve) => setTimeout(resolve, 40));
            if (shouldFailNextEnsure) {
              throw new Error('transient partition failure');
            }
          }
          return target.execute(query);
        };
      }
      return Reflect.get(target, prop, receiver);
    },
  });

  const app = Fastify();
  app.decorate('db', wrappedDb);
  app.decorate('portalOrigin', origin);
  app.decorate('portalUser', async () => null);
  await app.register(eventsRoutes, {
    enqueueRevenue: async () => {},
    rateLimitPrefix: `gp-coalesce-${token}`,
  });

  const insertedEventIds: string[] = [];
  const postEvent = () =>
    app.inject({
      method: 'POST',
      url: '/api/events',
      headers: { origin },
      payload: { gameId, eventType: 'loadingStart' },
    });

  try {
    // 4 concurrent requests hit one transient failure: only 1 ensure_events_partition call runs, none cached.
    const failedBurst = await Promise.all([postEvent(), postEvent(), postEvent(), postEvent()]);
    expect(ensureExecCount).toBe(1);
    expect(failedBurst.every((res) => res.statusCode === 500)).toBe(true);

    // Recovery: next concurrent burst retries once and caches on success.
    shouldFailNextEnsure = false;
    const recoveredBurst = await Promise.all([postEvent(), postEvent(), postEvent()]);
    expect(ensureExecCount).toBe(2);
    for (const res of recoveredBurst) {
      expect(res.statusCode).toBe(201);
      const body = res.json() as { events: Array<{ id: string }> };
      insertedEventIds.push(...body.events.map((e) => e.id));
    }

    // Subsequent call for the same UTC date uses ensuredDates without another DB call.
    const cachedRes = await postEvent();
    expect(cachedRes.statusCode).toBe(201);
    expect(ensureExecCount).toBe(2);
    const cachedBody = cachedRes.json() as { events: Array<{ id: string }> };
    insertedEventIds.push(...cachedBody.events.map((e) => e.id));
  } finally {
    await app.close();
    if (insertedEventIds.length > 0) {
      await db.delete(events).where(inArray(events.id, insertedEventIds)).catch(() => {});
    }
    await db.delete(games).where(eq(games.id, gameId)).catch(() => {});
    await db.delete(categories).where(eq(categories.id, categoryId)).catch(() => {});
    await db.delete(studios).where(eq(studios.id, studioId)).catch(() => {});
  }
});
