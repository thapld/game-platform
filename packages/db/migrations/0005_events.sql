CREATE TYPE "public"."revenue_import_status" AS ENUM('pending', 'processing', 'completed', 'failed');--> statement-breakpoint
CREATE TYPE "public"."traffic_source" AS ENUM('portal', 'studio');--> statement-breakpoint
CREATE TABLE "daily_game_stats" (
	"stat_date" date NOT NULL,
	"game_id" text NOT NULL,
	"plays" integer DEFAULT 0 NOT NULL,
	"plays_portal" integer DEFAULT 0 NOT NULL,
	"plays_studio" integer DEFAULT 0 NOT NULL,
	"unique_players" integer DEFAULT 0 NOT NULL,
	"loads_started" integer DEFAULT 0 NOT NULL,
	"loads_succeeded" integer DEFAULT 0 NOT NULL,
	"gameplay_stops" integer DEFAULT 0 NOT NULL,
	"happytime_count" integer DEFAULT 0 NOT NULL,
	"ad_impressions_portal" integer DEFAULT 0 NOT NULL,
	"ad_impressions_studio" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "daily_game_stats_stat_date_game_id_pk" PRIMARY KEY("stat_date","game_id")
);
--> statement-breakpoint
CREATE TABLE "events" (
	"id" text NOT NULL,
	"game_id" text NOT NULL,
	"user_id" text,
	"session_id" text,
	"event_type" text NOT NULL,
	"traffic_source" "traffic_source" DEFAULT 'portal' NOT NULL,
	"ref_code" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"event_date" date NOT NULL,
	CONSTRAINT "events_id_event_date_pk" PRIMARY KEY("id","event_date")
) PARTITION BY RANGE ("event_date");
--> statement-breakpoint
CREATE TABLE "events_default" PARTITION OF "events" DEFAULT;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "ensure_events_partition"(target_date date) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
  partition_name text := 'events_' || to_char(target_date, 'YYYYMMDD');
  next_date date := target_date + 1;
BEGIN
  IF to_regclass(format('public.%I', partition_name)) IS NULL THEN
    IF EXISTS (SELECT 1 FROM "events_default" WHERE "event_date" >= target_date AND "event_date" < next_date LIMIT 1) THEN
      DROP TABLE IF EXISTS "_events_move";
      CREATE TEMP TABLE "_events_move" (LIKE "events") ON COMMIT DROP;
      WITH moved AS (
        DELETE FROM "events_default"
        WHERE "event_date" >= target_date AND "event_date" < next_date
        RETURNING *
      )
      INSERT INTO "_events_move" SELECT * FROM moved;
      EXECUTE format(
        'CREATE TABLE IF NOT EXISTS %I PARTITION OF "events" FOR VALUES FROM (%L) TO (%L)',
        partition_name, target_date, next_date
      );
      INSERT INTO "events" SELECT * FROM "_events_move";
      DROP TABLE IF EXISTS "_events_move";
    ELSE
      EXECUTE format(
        'CREATE TABLE IF NOT EXISTS %I PARTITION OF "events" FOR VALUES FROM (%L) TO (%L)',
        partition_name, target_date, next_date
      );
    END IF;
  END IF;
  RETURN partition_name;
END;
$$;
--> statement-breakpoint
CREATE TABLE "revenue_allocations" (
	"id" text PRIMARY KEY NOT NULL,
	"import_id" text NOT NULL,
	"stat_date" date NOT NULL,
	"game_id" text NOT NULL,
	"studio_id" text NOT NULL,
	"traffic_source" "traffic_source" NOT NULL,
	"impressions" integer DEFAULT 0 NOT NULL,
	"gross_cents" integer DEFAULT 0 NOT NULL,
	"share_bps" integer NOT NULL,
	"studio_net_cents" integer DEFAULT 0 NOT NULL,
	"portal_net_cents" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "revenue_imports" (
	"id" text PRIMARY KEY NOT NULL,
	"uploaded_by" text,
	"filename" text NOT NULL,
	"csv_content" text NOT NULL,
	"rows" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" "revenue_import_status" DEFAULT 'pending' NOT NULL,
	"row_count" integer DEFAULT 0 NOT NULL,
	"total_gross_cents" integer DEFAULT 0 NOT NULL,
	"error_message" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "daily_game_stats" ADD CONSTRAINT "daily_game_stats_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "revenue_allocations" ADD CONSTRAINT "revenue_allocations_import_id_revenue_imports_id_fk" FOREIGN KEY ("import_id") REFERENCES "public"."revenue_imports"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "revenue_allocations" ADD CONSTRAINT "revenue_allocations_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "revenue_allocations" ADD CONSTRAINT "revenue_allocations_studio_id_studios_id_fk" FOREIGN KEY ("studio_id") REFERENCES "public"."studios"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "revenue_imports" ADD CONSTRAINT "revenue_imports_uploaded_by_users_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "daily_game_stats_game_date_idx" ON "daily_game_stats" USING btree ("game_id","stat_date");--> statement-breakpoint
CREATE INDEX "events_game_date_idx" ON "events" USING btree ("game_id","event_date","event_type");--> statement-breakpoint
CREATE INDEX "events_occurred_idx" ON "events" USING btree ("occurred_at");--> statement-breakpoint
CREATE UNIQUE INDEX "revenue_allocations_import_row_idx" ON "revenue_allocations" USING btree ("import_id","stat_date","game_id","traffic_source");--> statement-breakpoint
CREATE INDEX "revenue_allocations_studio_date_idx" ON "revenue_allocations" USING btree ("studio_id","stat_date");--> statement-breakpoint
CREATE INDEX "revenue_allocations_game_date_idx" ON "revenue_allocations" USING btree ("game_id","stat_date");
--> statement-breakpoint
SELECT "ensure_events_partition"(((now() AT TIME ZONE 'UTC')::date + day_offset)::date)
FROM generate_series(0, 7) AS day_offset;