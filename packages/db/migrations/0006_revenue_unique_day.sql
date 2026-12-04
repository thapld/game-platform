DROP INDEX "revenue_allocations_import_row_idx";--> statement-breakpoint
CREATE UNIQUE INDEX "revenue_allocations_day_game_source_idx" ON "revenue_allocations" USING btree ("stat_date","game_id","traffic_source");--> statement-breakpoint
CREATE INDEX "revenue_allocations_import_idx" ON "revenue_allocations" USING btree ("import_id");