CREATE TABLE "problems" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"key" text NOT NULL,
	"kind" text NOT NULL,
	"subject" text,
	"server" text,
	"since" timestamp with time zone NOT NULL,
	"parts" jsonb NOT NULL,
	"opened_at" timestamp with time zone NOT NULL,
	"closed_at" timestamp with time zone,
	"ending" text,
	"part_of" uuid
);
--> statement-breakpoint
ALTER TABLE "awaited" ADD COLUMN "left_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "databases" ADD COLUMN "left_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "gaps" ADD COLUMN "server" text;--> statement-breakpoint
CREATE UNIQUE INDEX "problems_open" ON "problems" ("key") WHERE "closed_at" is null;--> statement-breakpoint
CREATE INDEX "problems_closed_at" ON "problems" ("closed_at");