CREATE TABLE "messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"row" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"problem_id" uuid,
	"is_over" boolean DEFAULT false NOT NULL,
	"basis" text,
	"title" text NOT NULL,
	"text" text NOT NULL,
	"sent_text" text,
	"discord_id" text,
	"replace_at" timestamp with time zone,
	"replaced_id" text
);
--> statement-breakpoint
ALTER TABLE "self" ADD COLUMN "reminded_on" text;--> statement-breakpoint
CREATE UNIQUE INDEX "messages_problem" ON "messages" ("problem_id");--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_problem_id_problems_id_fkey" FOREIGN KEY ("problem_id") REFERENCES "problems"("id") ON DELETE CASCADE;