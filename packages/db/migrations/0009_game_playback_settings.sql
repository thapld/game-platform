CREATE TYPE "public"."game_display_mode" AS ENUM('landscape', 'portrait', 'adaptive');--> statement-breakpoint
ALTER TABLE "games" ADD COLUMN "display_mode" "game_display_mode" DEFAULT 'landscape' NOT NULL;--> statement-breakpoint
ALTER TABLE "games" ADD COLUMN "preroll_enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "games" ADD COLUMN "rewarded_enabled" boolean DEFAULT true NOT NULL;