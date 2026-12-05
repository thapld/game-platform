# SPEC: Fix `events` partition deadlock (40P01) in `ensure_events_partition`, partition drops, and `purge-accounts`

> Status: **Blocked on Owner Gate (new additive DB migration `0010_ensure_events_partition_lock_order.sql`)**. Addresses CI run `47512240391` (attempt 1, `main` commit `ee6ecc3`) failure in `apps/api/test/events.test.ts:131` (`SELECT ensure_events_partition($1::date)` with `'2026-05-12'` → `PostgresError 40P01 deadlock detected`) and two real production deadlock paths discovered during root-cause investigation.

## 1. Goal

Eliminate `40P01` deadlocks on `events` partition creation and teardown across both production (API ingest, BullMQ worker jobs, direct SQL callers) and parallel tests by moving serialization and the complete canonical D29/D39 lock hierarchy (`pg_advisory_xact_lock → users → games → events → events_default`) into PostgreSQL via a new additive migration redefining `ensure_events_partition(date)`, adding a matching `dropEventsPartition` helper in `@gp/db/events`, enforcing D29 lock order in worker `purge-accounts`, and coalescing concurrent in-flight partition creation in API ingest.

## 2. Gate (Autonomy Gate — Owner Approval Required)

**Gate: YES — New additive PostgreSQL migration required before Slice S1 starts.**

- **Never edit** existing applied migration `packages/db/migrations/0005_events.sql`.
- **New migration files**:
  - `packages/db/migrations/0010_ensure_events_partition_lock_order.sql`
  - `packages/db/migrations/meta/_journal.json` (append entry `idx: 10`, `tag: "0010_ensure_events_partition_lock_order"`, generated via `drizzle-kit generate --custom --name=ensure_events_partition_lock_order` — no schema snapshot diff because no table/column/constraint changes).
- **Risk profile**: Pure `CREATE OR REPLACE FUNCTION` on `public.ensure_events_partition(date)`. Additive, idempotent, zero table rewrites, zero data loss, safe to roll forward and compatible with PostgreSQL 16 (production VPS) and PostgreSQL 17 (local/CI).
- **Exact SQL for `packages/db/migrations/0010_ensure_events_partition_lock_order.sql`**:

```sql
CREATE OR REPLACE FUNCTION "ensure_events_partition"(target_date date) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
  partition_name text := 'events_' || to_char(target_date, 'YYYYMMDD');
  next_date date := target_date + 1;
BEGIN
  -- Lock-free fast path when the daily partition already exists.
  IF to_regclass(format('public.%I', partition_name)) IS NOT NULL THEN
    RETURN partition_name;
  END IF;

  -- Serialize partition lifecycle DDL across all callers (API, worker, direct SQL)
  -- before acquiring table locks so thundering-herd waiters at UTC midnight do not
  -- queue SHARE ROW EXCLUSIVE locks on users/games.
  PERFORM pg_advisory_xact_lock(hashtextextended('gp.events_partition', 0));

  -- Re-check against pg_class (fresh READ COMMITTED statement snapshot in VOLATILE
  -- PL/pgSQL) so queued callers return immediately without taking table locks.
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = partition_name
  ) THEN
    RETURN partition_name;
  END IF;

  -- Canonical D29/D39 lock order: users -> games -> events -> events_default.
  -- 1) users, games (SHARE ROW EXCLUSIVE) matches cascading user/game deletes.
  -- 2) events, events_default (ACCESS EXCLUSIVE) matches Postgres partition DDL
  --    and prevents both the events <-> events_default lock-order inversion and
  --    concurrent inserts into events_default racing between EXISTS and CREATE.
  LOCK TABLE "public"."users", "public"."games" IN SHARE ROW EXCLUSIVE MODE;
  LOCK TABLE "public"."events", "public"."events_default" IN ACCESS EXCLUSIVE MODE;

  IF EXISTS (
    SELECT 1
    FROM "public"."events_default"
    WHERE "event_date" >= target_date AND "event_date" < next_date
    LIMIT 1
  ) THEN
    DROP TABLE IF EXISTS "_events_move";
    CREATE TEMP TABLE "_events_move" (LIKE "public"."events") ON COMMIT DROP;
    WITH moved AS (
      DELETE FROM "public"."events_default"
      WHERE "event_date" >= target_date AND "event_date" < next_date
      RETURNING *
    )
    INSERT INTO "_events_move" SELECT * FROM moved;
    EXECUTE format(
      'CREATE TABLE IF NOT EXISTS "public".%I PARTITION OF "public"."events" FOR VALUES FROM (%L) TO (%L)',
      partition_name, target_date, next_date
    );
    INSERT INTO "public"."events" SELECT * FROM "_events_move";
    DROP TABLE IF EXISTS "_events_move";
  ELSE
    EXECUTE format(
      'CREATE TABLE IF NOT EXISTS "public".%I PARTITION OF "public"."events" FOR VALUES FROM (%L) TO (%L)',
      partition_name, target_date, next_date
    );
  END IF;

  RETURN partition_name;
END;
$$;
```

## 3. Root Cause & Empirical Evidence

### All code paths touching `ensure_events_partition` / `events` partitions
- **SQL definition**: `packages/db/migrations/0005_events.sql:36-67` (invoked during initial migration at `0005_events.sql:112-113` for `[today, today+7]`).
- **TypeScript wrapper**: `packages/db/src/schema/events.ts:205-224` (`ensureEventsPartition`), which currently runs `LOCK TABLE users, games IN SHARE ROW EXCLUSIVE MODE` (`events.ts:219`) before `SELECT ensure_events_partition($1::date)` (`events.ts:221`).
- **Production API ingest**: `apps/api/src/events/routes.ts:102,229-232` (`POST /api/events` checks in-process `ensuredDates: Set<string>` without in-flight promise coalescing and calls `ensureEventsPartition(app.db, eventDate)`).
- **Production BullMQ worker**:
  - `apps/worker/src/stats/aggregate.ts:130-135` (`rollup` job scheduled `5 0 * * *` via `apps/worker/src/runner.ts:84` calls `ensureEventsPartition` for `targetDate` + `[today, today+7]`).
  - `apps/worker/src/stats/aggregate.ts:116-129` (`purge-accounts` job scheduled `15 * * * *` via `apps/worker/src/runner.ts:83` runs `SELECT ... FROM users FOR UPDATE` → `DELETE FROM events` → `DELETE FROM users` inside one transaction).
  - `apps/worker/src/stats/trending.ts:8-48` (`refreshCatalogTrends`, dispatched by `catalog-trends` at `apps/worker/src/stats/aggregate.ts:115` / `apps/worker/src/runner.ts:82`, locks `games` in `SHARE ROW EXCLUSIVE MODE` inside a transaction before its `WITH plays AS (... FROM events ...) UPDATE games` CTE).
- **Production manual purge**: `apps/api/src/catalog/purge-fixtures.ts:210-212` (already enforces `LOCK TABLE users, games IN ROW EXCLUSIVE MODE` per D29/D38).
- **Tests running in parallel against one DB (`apps/api` Vitest & `apps/worker`)**:
  - `apps/api/test/events.test.ts:135` (`'2026-05-12'`)
  - `apps/api/test/events-partition.test.ts:42,52-55,60,62` (wraps its `DROP TABLE` cleanup at line 53 in `LOCK TABLE users, games IN SHARE ROW EXCLUSIVE MODE`)
  - `apps/api/test/events-telemetry.test.ts:145` (`2026-06-20`, `2026-06-21`, `2026-06-25`)
  - `apps/api/test/fixture-policy.test.ts:206,253,353,721,783,800` (**line 800 runs unguarded `DROP TABLE IF EXISTS "${partitionName}"` with no table locks**)
  - `apps/worker/test/stats-revenue.test.ts:331-332` and `e2e/tests/wave-b.spec.ts:283`.

### Three compounding root causes (production IS affected)

1. **Lock-order inversion and missing serialization in SQL `ensure_events_partition` (`packages/db/migrations/0005_events.sql:36-67`)**:
   - Line 43 executes `SELECT 1 FROM "events_default" ...`, acquiring `AccessShareLock` on `events_default` **before** line 53/60 (`CREATE TABLE ... PARTITION OF "events"`, PL/pgSQL line 23 in the CI stack).
   - Inspected via `pg_locks` on `postgres:17-alpine`: `CREATE TABLE ... PARTITION OF "events"` acquires `AccessExclusiveLock` on `events` **first**, then `AccessExclusiveLock` on `events_default` (constraint check/update), then `ShareRowExclusiveLock` on FK targets `games` and `users`.
   - `DROP TABLE events_YYYYMMDD` acquires the exact same lock sequence: `AccessExclusiveLock(events)` → `AccessExclusiveLock(events_default)` → `ShareRowExclusiveLock(games, users)`.
   - Because `ensure_events_partition` locks `events_default` (`AccessShareLock`) before `events` (`AccessExclusiveLock`) and holds no SQL-level serialization lock:
     - **Direct concurrent SQL callers** (`SELECT ensure_events_partition(d1)` + `SELECT ensure_events_partition(d2)`) deadlock immediately on `AccessExclusiveLock(events)` ↔ `AccessExclusiveLock(events_default)` (**Repro A**).
     - **Any concurrent partition `DROP TABLE` / `DETACH PARTITION`** (today in `fixture-policy.test.ts:800`; in production if partition retention drops are added) deadlocks on `AccessExclusiveLock(events)` ↔ `AccessExclusiveLock(events_default)` (**Repro B**), and even with `events → events_default` fixed would still deadlock on `events` ↔ `users, games` unless the drop also locks `users, games` first.
     - Between `0005_events.sql:43` and `0005_events.sql:60`, a concurrent `INSERT INTO events` landing in `events_default` can also cause `CREATE TABLE ... PARTITION OF` to fail with a default-partition constraint violation.

2. **Exact CI run `47512240391` smoking gun (`events.test.ts:135` vs `fixture-policy.test.ts:800`)**:
   - On a freshly migrated Postgres database (`gp_repro_59`), `oid(events) = 49889` and `oid(events_default) = 49897` (delta = **`8`**), matching CI's `16931 - 16923 = 8`.
   - During parallel Vitest execution in `pnpm check`:
     - Process 196 (`apps/api/test/events.test.ts:135`) ran `ensureEventsPartition(db, '2026-05-12')`: acquired `ShareRowExclusiveLock` on `users, games`, ran `0005_events.sql:43` (`AccessShareLock` on `events_default` `16931`), and reached PL/pgSQL line 23 (`CREATE TABLE ... PARTITION OF "events"`) waiting for `AccessExclusiveLock` on `events` (`16923`).
     - Process 181 (`apps/api/test/fixture-policy.test.ts:800`) ran unguarded `DROP TABLE IF EXISTS "events_21xx..."`: acquired `AccessExclusiveLock` on `events` (`16923`), then blocked waiting for `AccessExclusiveLock` on `events_default` (`16931`) held by Process 196.
   - **Repro B reproduced this exact `40P01` signature byte-for-byte on iteration 2.**

3. **Real production deadlock in worker `purge-accounts` (`apps/worker/src/stats/aggregate.ts:116-129`)**:
   - `purge-accounts` runs hourly at `:15` (`apps/worker/src/runner.ts:83`). Line 119 runs `SELECT id FROM users ... FOR UPDATE`, which acquires **`RowShareLock`** on `users` — **compatible** with `ensureEventsPartition`'s `ShareRowExclusiveLock` on `users`!
   - Line 123 then runs `DELETE FROM events WHERE user_id IN (...)` (`RowExclusiveLock` on `events`), and line 125 runs `DELETE FROM users WHERE id IN (...)` (`RowExclusiveLock` on `users`).
   - When API `POST /api/events` (`apps/api/src/events/routes.ts:230`) or worker `daily-stats-rollup` (`apps/worker/src/stats/aggregate.ts:131-134`) concurrently creates a missing partition, `ensureEventsPartition` acquires `ShareRowExclusiveLock(users, games)` and waits for `AccessExclusiveLock(events)` (held by `purge-accounts`), while `purge-accounts` waits for `RowExclusiveLock(users)` (held by `ensureEventsPartition`).
   - **Repro C reproduced this exact production `40P01` deadlock deterministically (100% failure rate).**
   - Separately, `apps/api/src/events/routes.ts:102,229-232` lacks in-flight promise coalescing, so a burst of `POST /api/events` requests at UTC midnight all issue redundant `ensureEventsPartition` calls concurrently.

### Local Reproduction Proof (`postgres:17-alpine`, isolated DB `gp_repro_59`, `ee6ecc3`)
- Relation OIDs in `gp_repro_59`: `49465=games`, `49523=users`, `49889=events`, `49897=events_default` (`49897 - 49889 = 8`).
- **Repro A** (2 concurrent `SELECT ensure_events_partition(d1/d2)` calls) — triggered on iteration 1:
  ```text
  ERROR:  deadlock detected
  DETAIL:  Process 9217 waits for AccessExclusiveLock on relation 49889 of database 49351; blocked by process 9216.
  Process 9216 waits for AccessExclusiveLock on relation 49897 of database 49351; blocked by process 9217.
  CONTEXT:  SQL statement "CREATE TABLE IF NOT EXISTS events_20910102 PARTITION OF "events" FOR VALUES FROM ('2091-01-02') TO ('2091-01-03')"
  PL/pgSQL function ensure_events_partition(date) line 23 at EXECUTE
  ```
- **Repro B** (TS `ensureEventsPartition` `LOCK users, games SRE` vs unguarded `DROP TABLE`, matching `events.test.ts:135` vs `fixture-policy.test.ts:800`) — triggered on iteration 2:
  ```text
  ERROR:  deadlock detected
  DETAIL:  Process 9258 waits for AccessExclusiveLock on relation 49889 of database 49351; blocked by process 9259.
  Process 9259 waits for AccessExclusiveLock on relation 49897 of database 49351; blocked by process 9258.
  CONTEXT:  SQL statement "CREATE TABLE IF NOT EXISTS events_20920302 PARTITION OF "events" FOR VALUES FROM ('2092-03-02') TO ('2092-03-03')"
  PL/pgSQL function ensure_events_partition(date) line 23 at EXECUTE
  ```
- **Repro C** (TS `ensureEventsPartition` vs worker `purge-accounts` `FOR UPDATE → DELETE events → DELETE users`) — deterministic 1/1:
  ```text
  ERROR:  deadlock detected
  DETAIL:  Process 9277 waits for AccessExclusiveLock on relation 49889 of database 49351; blocked by process 9271.
  Process 9271 waits for RowExclusiveLock on relation 49523 of database 49351; blocked by process 9277.
  CONTEXT:  SQL statement "CREATE TABLE IF NOT EXISTS events_20930401 PARTITION OF "events" FOR VALUES FROM ('2093-04-01') TO ('2093-04-02')"
  PL/pgSQL function ensure_events_partition(date) line 23 at EXECUTE
  ```
- Prototype verification of the proposed SQL + locked drop + fixed `purge-accounts` on `gp_repro_59`: **0 deadlocks** across Verify A (20 concurrent direct SQL calls across 10 fresh dates), Verify B (10x concurrent create vs locked drop), and Verify C (deterministic `purge-accounts` vs `ensure_events_partition`). (`gp_repro_59` dropped afterward.)

## 4. Codebase Map & Top 3 Riskiest Files

```text
packages/db/migrations/0005_events.sql        Original events table + buggy ensure_events_partition SQL (MUST NOT EDIT)
packages/db/migrations/0010_ensure_events_partition_lock_order.sql  NEW additive migration redefining ensure_events_partition
packages/db/migrations/meta/_journal.json     Drizzle migration journal (append idx 10)
packages/db/src/schema/events.ts              ensureEventsPartition wrapper + new dropEventsPartition helper
apps/api/src/events/routes.ts                 POST /api/events ingest; add in-flight promise coalescing for ensuredDates
apps/worker/src/stats/aggregate.ts            purge-accounts (missing ROW EXCLUSIVE on users before DELETE events) + rollup
apps/worker/src/runner.ts                     Cron schedules (purge-accounts :15 hourly, rollup 00:05 daily; read-only)
apps/api/test/events-partition.test.ts        Partition concurrency regression tests + dropEventsPartition cleanup
apps/api/test/fixture-policy.test.ts          Line 800 unguarded DROP TABLE -> replace with dropEventsPartition(db, day)
apps/worker/test/stats-revenue.test.ts        Add deterministic purge-accounts vs ensureEventsPartition concurrency test
```

Top 3 riskiest files (1-based line numbers):
1. `packages/db/migrations/0010_ensure_events_partition_lock_order.sql` (+ `meta/_journal.json`): Must apply cleanly via `drizzle-kit migrate` on both fresh databases and existing databases at `0009`, work on PostgreSQL 16 and 17, preserve exact return value (`events_YYYYMMDD`) and `events_default` row-migration semantics, and avoid any `ALTER TABLE` statements that would trip `fixture-policy.test.ts:694`'s FK migration scan.
2. `packages/db/src/schema/events.ts:194-224`: `ensureEventsPartition` is imported across `apps/api`, `apps/worker`, and `e2e`; its signature must remain backward-compatible (`ensureEventsPartition(db, dateInput): Promise<string>`), and new `dropEventsPartition(db, dateInput)` must strictly validate via `toUtcDateString` so it can only drop `public.events_YYYYMMDD` with the exact same lock hierarchy.
3. `apps/worker/src/stats/aggregate.ts:116-129`: Adding `LOCK TABLE users IN ROW EXCLUSIVE MODE` inside `if (ids.length)` before `tx.delete(events)` must preserve exact `purge-accounts` deletion semantics (GDPR deletion of user's `events` before `users` delete) and take zero extra locks when `ids.length === 0`.

## 5. Design & Evaluated Alternatives

- **Chosen — SQL-enforced canonical lock order + advisory serialization (`0010` migration) + `dropEventsPartition` helper + `purge-accounts` D29 lock + API in-flight coalescing**:
  - Fixes all three root causes at the database and production-code level: direct SQL callers, TypeScript callers, partition drops, and hourly `purge-accounts` all obey one acyclic global lock order (`advisory('gp.events_partition') → users → games → events → events_default`).
  - `pg_advisory_xact_lock` + `pg_catalog.pg_class` re-check prevents UTC-midnight thundering herds from stacking `SHARE ROW EXCLUSIVE` locks on `users`/`games`.
  - Locking `events, events_default` in `ACCESS EXCLUSIVE MODE` before checking `events_default` adds zero extra lock strength (identical to what `CREATE TABLE ... PARTITION OF` already acquires) while closing both the `events ↔ events_default` deadlock and the `events_default` insert-between-EXISTS-and-CREATE race.
- **Rejected — Fix `fixture-policy.test.ts:800` only (test-only isolation)**: Leaves SQL `ensure_events_partition` broken for direct concurrent SQL callers and leaves production `purge-accounts` vs `ensureEventsPartition` deadlocking (`Repro C`).
- **Rejected — Retry on `40P01` in TypeScript**: Masks real lock-order bugs, wastes Postgres deadlock-detector timeout (~1 s per deadlock), and leaves SQL callers unprotected.
- **Rejected — Advisory lock alone without `LOCK TABLE users, games`**: `DELETE FROM users` / `DELETE FROM games` does not acquire the advisory lock, so removing `LOCK TABLE users, games` re-introduces the `12161e2` user/game delete deadlock tested by `apps/api/test/events-partition.test.ts:27`.
- **Rejected — Drop `events_default` partition**: Would cause `INSERT INTO events` to hard-fail if a partition were ever missing; keeping `events_default` as a safety net with correct lock order preserves resilience.

## 6. Files Touched

- **Create**:
  - `docs/specs/2026-12-05-events-partition-deadlock/SPEC.md` (this spec)
  - `packages/db/migrations/0010_ensure_events_partition_lock_order.sql` *(Gate-approved before S1)*
- **Modify**:
  - `DECISIONS.md` (append D39 only)
  - `packages/db/migrations/meta/_journal.json` *(Gate-approved before S1)*
  - `packages/db/src/schema/events.ts`
  - `apps/api/src/events/routes.ts`
  - `apps/api/test/events-partition.test.ts`
  - `apps/api/test/fixture-policy.test.ts` (line 6 import + line 800 `dropEventsPartition(db, day)` only)
  - `apps/worker/src/stats/aggregate.ts`
  - `apps/worker/src/stats/trending.ts`
  - `apps/worker/test/stats-revenue.test.ts`
  - `CHANGELOG.md` (≤3-line entry at `neon-ship`, if shipped in a PR)
- **MUST NOT TOUCH**:
  - `packages/db/migrations/0000*.sql` through `0009*.sql`, `packages/db/migrations/meta/0000_snapshot.json` through `0009_snapshot.json`
  - `pnpm-lock.yaml`, `design/stitch/**`, `infra/certs/**`, `.env*`, `.github/**`, `infra/**`, `scripts/**`, `apps/web/**`, `apps/game-edge/**`, `e2e/**`.

## 7. Risks Ranked (high → low)

1. **`drizzle-kit migrate` journal/checksum mismatch on custom migration `0010`**: *Mitigation*: Generate `0010` via `drizzle-kit generate --custom --name=ensure_events_partition_lock_order` (matching `_journal.json` format), then test `pnpm db:migrate` on both a fresh database and a database migrated through `0009` first before applying `0010`.
2. **Calling `ensureEventsPartition` inside an outer transaction already holding locks on `users`/`games`/`events`**: *Mitigation*: Document the standalone-call precondition in `packages/db/src/schema/events.ts` JSDoc; verified all existing callers (`routes.ts:230`, `aggregate.ts:131-134`, all tests) call `ensureEventsPartition` outside any transaction.
3. **In-flight promise cache poisoning in `apps/api/src/events/routes.ts` on transient DB error**: *Mitigation*: Keep `ensuredDates: Set<string>` for completed dates and `inFlightDates: Map<string, Promise<string>>` cleaned up in `finally`, adding to `ensuredDates` only after `await` resolves; cover with a test or code inspection so failures are never cached.
4. **Test pollution leaving stray future `events_21xx*` partitions in the shared dev DB**: *Mitigation*: Every new concurrency test cleans up its generated future partitions via `dropEventsPartition` in `finally`.

## 8. Test Plan & Focused Toolsets

- **`<TEST_CMD>`**: `pnpm check` (runs `turbo run lint typecheck test` across all workspaces after `pnpm db:migrate`).
- **New concurrency tests (MUST fail with `40P01` before the fix and pass after)**:
  1. `apps/api/test/events-partition.test.ts`:
     - **N parallel direct SQL `SELECT ensure_events_partition(...)` calls** (e.g., 12 parallel calls across 6 fresh dates, 2 per date — same + adjacent dates): fails with `40P01` on `0005_events.sql` before migration `0010`, passes after `0010`; asserts all 6 partitions exist in `pg_inherits` and cleans up via `dropEventsPartition`.
     - **Parallel `ensureEventsPartition` + `dropEventsPartition` contention** (e.g., 8 parallel creates + drops on distinct fresh dates): verifies zero deadlocks and clean catalog state.
     - **Default-partition row migration under concurrent `ensureEventsPartition`**: seeds a row in `events_default` for a fresh date (via inserting before partition exists), runs parallel `ensureEventsPartition` calls for that date and an adjacent date, verifies zero deadlocks, 1 row in `events_YYYYMMDD`, and 0 rows remaining in `events_default` for that date.
     - **Existing regression test** (`creating an events partition while a user delete is in flight does not deadlock`) continues to pass unchanged (cleanup switched to `dropEventsPartition(db, day)`).
  2. `apps/worker/test/stats-revenue.test.ts`:
     - **Deterministic `purge-accounts` vs `ensureEventsPartition` concurrency test**: inserts an expired deleted user + an `events` row, synchronizes `purge-accounts` after `DELETE FROM events` while `ensureEventsPartition` runs for a fresh date; fails with `40P01` before the `aggregate.ts` fix (`Repro C`), passes after, and cleans up via `dropEventsPartition`.
- **Stability repeat**:
  - Run `apps/api` events tests 10x sequentially and 3x concurrently against the migrated DB to confirm zero flaky deadlocks:
    ```sh
    for i in $(seq 1 10); do
      pnpm --filter @gp/api exec vitest run test/events.test.ts test/events-partition.test.ts test/fixture-policy.test.ts || exit 1
    done
    ```
  - Run `pnpm --filter @gp/worker test` 5x sequentially to verify the `purge-accounts` concurrency test stability.
- **Focused toolsets**: Local CLI (`pnpm`, `drizzle-kit`, `vitest`, `node --test`, `docker compose`) only; no browser MCP, no Playwright/E2E changes, no SSH, no VPS access.

## 9. What We Will NOT Do

- Never edit existing applied migrations (`0000`–`0009`).
- No test loosening, no `--retry` / `retry` wrapper on `40P01`, no disabling Vitest file parallelism (`--no-file-parallelism`) as a workaround.
- No schema changes to `events` table columns, FKs, or `events_default` partition structure.
- No edits to `.github/**`, `infra/**`, `scripts/**`, `pnpm-lock.yaml`, `design/stitch/**`, `infra/certs/**`, `.env*`, `apps/web/**`, `apps/game-edge/**`, or `e2e/**`.
- No `git push`, PR creation, or VPS deploy during planning or slice execution.

## 10. Execution Mode & Slices

Sequential execution via `neon-slice` on branch `events-partition-deadlock` **after owner approves the Section 2 Migration Gate**:

| Slice | Owns | Files Touched | MUST NOT TOUCH | DONE WHEN |
|---|---|---|---|---|
| **S1** *(after Gate OK)* | New SQL migration `0010`, `@gp/db/events` helpers (`ensureEventsPartition`, `dropEventsPartition`), API in-flight coalescing, API partition concurrency tests & `fixture-policy.test.ts:800` cleanup fix | `packages/db/migrations/0010_ensure_events_partition_lock_order.sql`, `packages/db/migrations/meta/_journal.json`, `packages/db/src/schema/events.ts`, `apps/api/src/events/routes.ts`, `apps/api/test/events-partition.test.ts`, `apps/api/test/fixture-policy.test.ts` | `packages/db/migrations/0000..0009*.sql`, `packages/db/migrations/meta/0000..0009_snapshot.json`, `apps/worker/**`, `apps/web/**`, `apps/game-edge/**`, `e2e/**`, `infra/**`, `scripts/**`, `.github/**`, `pnpm-lock.yaml`, `design/stitch/**`, `infra/certs/**`, `.env*`, `DECISIONS.md` | `0010` applies cleanly via `pnpm db:migrate` on both fresh and upgraded (`0009 → 0010`) DBs; new direct-SQL concurrency test verified failing before `0010` and passing after; `ensureEventsPartition` uses the SQL function without redundant outer locks; `dropEventsPartition` replaces both raw `DROP TABLE` sites (`events-partition.test.ts`, `fixture-policy.test.ts`); `routes.ts` coalesces in-flight `ensureEventsPartition` per UTC date without caching failures; `pnpm check` and the 10x API Vitest stability repeat pass with pasted output |
| **S2** *(depends on S1)* | Worker `purge-accounts` D29 lock order fix + deterministic concurrency regression test | `apps/worker/src/stats/aggregate.ts`, `apps/worker/test/stats-revenue.test.ts` | `packages/**`, `apps/api/**`, `apps/web/**`, `apps/game-edge/**`, `e2e/**`, `infra/**`, `scripts/**`, `.github/**`, `pnpm-lock.yaml`, `design/stitch/**`, `infra/certs/**`, `.env*`, `DECISIONS.md` | `purge-accounts` executes `LOCK TABLE users IN ROW EXCLUSIVE MODE` inside `if (ids.length)` before `tx.delete(events)`; new deterministic concurrency test in `stats-revenue.test.ts` verified failing (`40P01`) before the fix and passing after; `pnpm check` and 5x worker test repeat pass with pasted output; `git status --untracked-files=all` contains only allowed files |

### Command Runbook

- **Gate (before S1)**: Owner approves `packages/db/migrations/0010_ensure_events_partition_lock_order.sql` (Section 2).
- **Slice S1**: `Use neon-slice to execute Slice S1 from docs/specs/2026-12-05-events-partition-deadlock/SPEC.md (verify with pnpm db:migrate on fresh + upgraded DB, pnpm check, and the 10x API Vitest stability repeat).`
- **Slice S2**: `Use neon-slice to execute Slice S2 from docs/specs/2026-12-05-events-partition-deadlock/SPEC.md (verify with pnpm check and 5x worker test repeat).`
- **Review (fresh thread, `Gemini 4 Neon · HIGH`, or allowlisted fallback)**: `Use neon-review to audit the combined diff against docs/specs/2026-12-05-events-partition-deadlock/SPEC.md and DECISIONS.md (verify with pnpm check and stability repeats in Section 8).`
- **Fix (if Severity 1–2 > 0, then re-run `neon-review` in a fresh thread)**: `Use neon-fix to resolve the Severity 1-2 findings in REVIEW.md against docs/specs/2026-12-05-events-partition-deadlock/SPEC.md (test-first, verify with pnpm check).`
- **Escalate (if 2 consecutive identical failures / oscillation or >3 review/fix rounds)**: stop patching, re-check `docs/specs/2026-12-05-events-partition-deadlock/SPEC.md`, and run `/boost Fix events partition deadlock in packages/db/migrations/0010_ensure_events_partition_lock_order.sql and apps/worker/src/stats/aggregate.ts; verify with pnpm check`.
- **Ship (when Severity 1–2 = 0)**: `Use neon-ship to filter temporary files, update CHANGELOG.md, and open a Draft PR.`
- **Merge & Cleanup (owner-gated, after PR ready)**: `Use neon-merge to merge into main, sync local, and clean up the worktree.`
