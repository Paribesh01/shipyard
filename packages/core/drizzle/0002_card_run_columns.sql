ALTER TABLE "cards" ADD COLUMN "summary" text;--> statement-breakpoint
ALTER TABLE "cards" ADD COLUMN "conflict_files" jsonb;--> statement-breakpoint
ALTER TABLE "cards" ADD COLUMN "attempt" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "cards" ADD COLUMN "agent_pid" integer;