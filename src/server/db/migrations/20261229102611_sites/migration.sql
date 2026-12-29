CREATE TABLE "check_pauses" (
	"began_at" timestamp with time zone PRIMARY KEY,
	"ended_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "outages" (
	"address" text,
	"began_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	CONSTRAINT "outages_pkey" PRIMARY KEY("address","began_at")
);
--> statement-breakpoint
CREATE TABLE "sites" (
	"address" text PRIMARY KEY,
	"first_checked_at" timestamp with time zone NOT NULL,
	"back_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "self" ADD COLUMN "checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "outages" ADD CONSTRAINT "outages_address_sites_address_fkey" FOREIGN KEY ("address") REFERENCES "sites"("address") ON DELETE CASCADE;