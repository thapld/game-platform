import { randomInt } from 'node:crypto';
import { connectDatabase, databaseUrl } from '@gp/db';
import { users } from '@gp/db/auth';
import { games } from '@gp/db/catalog';
import { ensureEventsPartition, events } from '@gp/db/events';
import { sql } from 'drizzle-orm';
import { afterAll, expect, test } from 'vitest';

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

  await db.transaction(async (tx) => {
    await tx.execute(sql`LOCK TABLE ${users}, ${games} IN SHARE ROW EXCLUSIVE MODE`);
    await tx.execute(sql.raw(`DROP TABLE IF EXISTS "${partitionName}"`));
  });
});

test('ensuring an existing partition is a no-op that returns its name', async () => {
  const today = new Date().toISOString().slice(0, 10);
  const name = await ensureEventsPartition(db, today);
  expect(name).toBe(`events_${today.replaceAll('-', '')}`);
  expect(await ensureEventsPartition(db, today)).toBe(name);
});
