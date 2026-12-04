CREATE TYPE "public"."leaderboard_sort" AS ENUM('asc', 'desc');--> statement-breakpoint
CREATE TABLE "cloud_data" (
	"user_id" text NOT NULL,
	"game_id" text NOT NULL,
	"key" text NOT NULL,
	"value" jsonb NOT NULL,
	"size_bytes" integer NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cloud_data_user_id_game_id_key_pk" PRIMARY KEY("user_id","game_id","key")
);
--> statement-breakpoint
CREATE TABLE "leaderboards_def" (
	"game_id" text NOT NULL,
	"id" text NOT NULL,
	"name" jsonb DEFAULT '{"en":"","vi":""}'::jsonb NOT NULL,
	"min" double precision NOT NULL,
	"max" double precision NOT NULL,
	"sort" "leaderboard_sort" DEFAULT 'desc' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leaderboards_def_game_id_id_pk" PRIMARY KEY("game_id","id")
);
--> statement-breakpoint
CREATE TABLE "scores" (
	"game_id" text NOT NULL,
	"board_id" text NOT NULL,
	"user_id" text NOT NULL,
	"score" double precision NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "scores_game_id_board_id_user_id_pk" PRIMARY KEY("game_id","board_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "cloud_data" ADD CONSTRAINT "cloud_data_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloud_data" ADD CONSTRAINT "cloud_data_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leaderboards_def" ADD CONSTRAINT "leaderboards_def_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scores" ADD CONSTRAINT "scores_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scores" ADD CONSTRAINT "scores_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scores" ADD CONSTRAINT "scores_game_id_board_id_leaderboards_def_game_id_id_fk" FOREIGN KEY ("game_id","board_id") REFERENCES "public"."leaderboards_def"("game_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "cloud_data_user_game_idx" ON "cloud_data" USING btree ("user_id","game_id");--> statement-breakpoint
CREATE INDEX "scores_board_score_idx" ON "scores" USING btree ("game_id","board_id","score");