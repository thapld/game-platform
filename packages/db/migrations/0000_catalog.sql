CREATE EXTENSION IF NOT EXISTS unaccent;
--> statement-breakpoint
CREATE EXTENSION IF NOT EXISTS pg_trgm;
--> statement-breakpoint
CREATE TYPE "public"."catalog_status" AS ENUM('draft', 'published', 'archived');--> statement-breakpoint
CREATE TABLE "categories" (
	"id" text PRIMARY KEY NOT NULL,
	"name" jsonb NOT NULL,
	"position" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "games" (
	"id" text PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"title" jsonb NOT NULL,
	"short_title" jsonb,
	"description" jsonb NOT NULL,
	"category_id" text NOT NULL,
	"tags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"controls" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"cover_url" text NOT NULL,
	"status" "catalog_status" DEFAULT 'draft' NOT NULL,
	"live_build_id" text,
	"studio_id" text NOT NULL,
	"studio_name" text DEFAULT '' NOT NULL,
	"featured_rank" integer,
	"catalog_rank" integer DEFAULT 0 NOT NULL,
	"player_count" integer DEFAULT 0 NOT NULL,
	"rating" real DEFAULT 0 NOT NULL,
	"badge" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"search_document" "tsvector" DEFAULT ''::tsvector NOT NULL,
	"search_title" text DEFAULT '' NOT NULL
);
--> statement-breakpoint
ALTER TABLE "games" ADD CONSTRAINT "games_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "games_slug_idx" ON "games" USING btree ("slug");--> statement-breakpoint
CREATE INDEX "games_public_idx" ON "games" USING btree ("status","category_id","catalog_rank");--> statement-breakpoint
CREATE INDEX "games_search_document_idx" ON "games" USING gin ("search_document") WHERE "games"."status" = 'published';--> statement-breakpoint
CREATE INDEX "games_search_title_idx" ON "games" USING gin ("search_title" gin_trgm_ops) WHERE "games"."status" = 'published';
--> statement-breakpoint
CREATE FUNCTION catalog_update_search() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  tag_text text;
BEGIN
  SELECT string_agg(concat_ws(' ', tag->>'en', tag->>'vi'), ' ')
    INTO tag_text
    FROM jsonb_array_elements(NEW.tags) AS tag;
  NEW.search_title := lower(unaccent(concat_ws(' ', NEW.title->>'en', NEW.title->>'vi', NEW.short_title->>'en', NEW.short_title->>'vi')));
  NEW.search_document :=
    setweight(to_tsvector('simple', NEW.search_title), 'A') ||
    setweight(to_tsvector('simple', lower(unaccent(coalesce(tag_text, '')))), 'B') ||
    setweight(to_tsvector('simple', lower(unaccent(concat_ws(' ', NEW.description->>'en', NEW.description->>'vi')))), 'C');
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER catalog_search_on_write
BEFORE INSERT OR UPDATE OF title, short_title, description, tags ON games
FOR EACH ROW EXECUTE FUNCTION catalog_update_search();
