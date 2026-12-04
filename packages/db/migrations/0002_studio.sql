CREATE TYPE "public"."build_status" AS ENUM('pending_upload', 'uploaded', 'checking', 'in_review', 'changes_requested', 'approved', 'rejected');--> statement-breakpoint
CREATE TYPE "public"."studio_status" AS ENUM('pending', 'approved', 'rejected');--> statement-breakpoint
CREATE TABLE "builds" (
	"id" text PRIMARY KEY NOT NULL,
	"game_id" text NOT NULL,
	"version" text NOT NULL,
	"size" integer NOT NULL,
	"status" "build_status" DEFAULT 'pending_upload' NOT NULL,
	"checks" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"runtime_checks" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"review_notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "game_backend_domains" (
	"game_id" text NOT NULL,
	"origin" text NOT NULL,
	CONSTRAINT "game_backend_domains_game_id_origin_pk" PRIMARY KEY("game_id","origin")
);
--> statement-breakpoint
CREATE TABLE "studio_game_definitions" (
	"game_id" text PRIMARY KEY NOT NULL,
	"achievements" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"leaderboards" jsonb DEFAULT '[]'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "studio_members" (
	"studio_id" text NOT NULL,
	"user_id" text NOT NULL,
	CONSTRAINT "studio_members_studio_id_user_id_pk" PRIMARY KEY("studio_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "studios" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"ref_code" text NOT NULL,
	"status" "studio_status" DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "studios_ref_code_unique" UNIQUE("ref_code")
);
--> statement-breakpoint
ALTER TABLE "builds" ADD CONSTRAINT "builds_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "game_backend_domains" ADD CONSTRAINT "game_backend_domains_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_game_definitions" ADD CONSTRAINT "studio_game_definitions_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_members" ADD CONSTRAINT "studio_members_studio_id_studios_id_fk" FOREIGN KEY ("studio_id") REFERENCES "public"."studios"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_members" ADD CONSTRAINT "studio_members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "builds_queue_idx" ON "builds" USING btree ("status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "builds_version_idx" ON "builds" USING btree ("game_id","version");--> statement-breakpoint
CREATE INDEX "studio_members_user_idx" ON "studio_members" USING btree ("user_id");