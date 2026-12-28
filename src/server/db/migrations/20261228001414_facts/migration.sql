CREATE TABLE "awaited" (
	"source" text,
	"type" text,
	"added_at" timestamp with time zone NOT NULL,
	"state" text DEFAULT 'unknown' NOT NULL,
	"since" timestamp with time zone,
	"why" text,
	CONSTRAINT "awaited_pkey" PRIMARY KEY("source","type")
);
--> statement-breakpoint
CREATE TABLE "databases" (
	"server" text,
	"name" text,
	"first_named_at" timestamp with time zone NOT NULL,
	"last_backup_at" timestamp with time zone,
	CONSTRAINT "databases_pkey" PRIMARY KEY("server","name")
);
--> statement-breakpoint
CREATE TABLE "facts" (
	"source" text,
	"id" text,
	"type" text NOT NULL,
	"subject" text NOT NULL,
	"time" timestamp with time zone NOT NULL,
	"received_at" timestamp with time zone NOT NULL,
	"outcome" text NOT NULL,
	"next_before" timestamp with time zone,
	"text" text,
	"data" jsonb NOT NULL,
	CONSTRAINT "facts_pkey" PRIMARY KEY("source","id")
);
--> statement-breakpoint
CREATE TABLE "gaps" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"began_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone NOT NULL,
	"reason" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "signals" (
	"source" text,
	"type" text,
	"subject" text,
	"fact_id" text NOT NULL,
	"time" timestamp with time zone NOT NULL,
	"received_at" timestamp with time zone NOT NULL,
	"outcome" text NOT NULL,
	"next_before" timestamp with time zone,
	"text" text,
	"data" jsonb NOT NULL,
	"last_ok_at" timestamp with time zone,
	"failures" integer NOT NULL,
	"failing_since" timestamp with time zone,
	"is_change" boolean NOT NULL,
	"state" text DEFAULT 'unknown' NOT NULL,
	"since" timestamp with time zone,
	"why" text,
	CONSTRAINT "signals_pkey" PRIMARY KEY("source","type","subject")
);
--> statement-breakpoint
CREATE INDEX "facts_received_at" ON "facts" ("received_at");