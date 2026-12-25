ALTER TABLE "cards" ADD COLUMN "pr_number" integer;--> statement-breakpoint
ALTER TABLE "cards" ADD COLUMN "pr_url" text;--> statement-breakpoint
ALTER TABLE "cards" ADD COLUMN "pr_state" text;--> statement-breakpoint
ALTER TABLE "repos" ADD COLUMN "github" text;--> statement-breakpoint
ALTER TABLE "repos" ADD CONSTRAINT "repos_github_unique" UNIQUE("github");