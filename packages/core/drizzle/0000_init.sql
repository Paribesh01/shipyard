CREATE TYPE "public"."agent_kind" AS ENUM('claude_code', 'codex');--> statement-breakpoint
CREATE TYPE "public"."card_status" AS ENUM('backlog', 'queued', 'running', 'needs_review', 'done', 'failed', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."event_kind" AS ENUM('log', 'tool_call', 'file_change', 'status', 'cost');--> statement-breakpoint
CREATE TYPE "public"."review_decision" AS ENUM('approve', 'send_back');--> statement-breakpoint
CREATE TABLE "card_deps" (
	"card_id" uuid NOT NULL,
	"depends_on_id" uuid NOT NULL,
	CONSTRAINT "card_deps_card_id_depends_on_id_pk" PRIMARY KEY("card_id","depends_on_id"),
	CONSTRAINT "card_deps_no_self" CHECK ("card_deps"."card_id" <> "card_deps"."depends_on_id")
);
--> statement-breakpoint
CREATE TABLE "card_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"card_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"kind" "event_kind" NOT NULL,
	"payload" jsonb NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "card_events_card_seq" UNIQUE("card_id","seq")
);
--> statement-breakpoint
CREATE TABLE "cards" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"repo_id" uuid NOT NULL,
	"title" text NOT NULL,
	"prompt" text NOT NULL,
	"agent" "agent_kind" NOT NULL,
	"base_branch" text NOT NULL,
	"status" "card_status" DEFAULT 'backlog' NOT NULL,
	"branch" text,
	"worktree_path" text,
	"max_minutes" integer DEFAULT 30 NOT NULL,
	"max_cost_usd" double precision DEFAULT 5 NOT NULL,
	"cost_usd" double precision DEFAULT 0 NOT NULL,
	"session_id" text,
	"run_id" text,
	"failure_reason" text,
	"event_seq" integer DEFAULT 0 NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "repos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"path" text NOT NULL,
	"default_branch" text DEFAULT 'main' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "repos_path_unique" UNIQUE("path")
);
--> statement-breakpoint
CREATE TABLE "reviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"card_id" uuid NOT NULL,
	"decision" "review_decision" NOT NULL,
	"comment" text,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "card_deps" ADD CONSTRAINT "card_deps_card_id_cards_id_fk" FOREIGN KEY ("card_id") REFERENCES "public"."cards"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "card_deps" ADD CONSTRAINT "card_deps_depends_on_id_cards_id_fk" FOREIGN KEY ("depends_on_id") REFERENCES "public"."cards"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "card_events" ADD CONSTRAINT "card_events_card_id_cards_id_fk" FOREIGN KEY ("card_id") REFERENCES "public"."cards"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cards" ADD CONSTRAINT "cards_repo_id_repos_id_fk" FOREIGN KEY ("repo_id") REFERENCES "public"."repos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_card_id_cards_id_fk" FOREIGN KEY ("card_id") REFERENCES "public"."cards"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "cards_status_idx" ON "cards" USING btree ("status","created_at");