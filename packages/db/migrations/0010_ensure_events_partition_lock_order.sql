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
