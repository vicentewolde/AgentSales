CREATE TABLE "listing_tour_scenes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"broker_id" uuid NOT NULL,
	"listing_id" uuid NOT NULL,
	"name" text NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"storage_path" text NOT NULL,
	"bytes" bigint NOT NULL,
	"checksum" text NOT NULL,
	"point_count" integer,
	"start_camera" jsonb,
	"flip" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "listing_tour_scenes_storage_path_unique" UNIQUE("storage_path"),
	CONSTRAINT "listing_tour_scenes_listing_checksum_unique" UNIQUE("listing_id","checksum"),
	CONSTRAINT "listing_tour_scenes_status" CHECK ("listing_tour_scenes"."status" IN ('pending', 'ready')),
	CONSTRAINT "listing_tour_scenes_name" CHECK (char_length("listing_tour_scenes"."name") BETWEEN 1 AND 40)
);
--> statement-breakpoint
ALTER TABLE "listing_tour_scenes" ADD CONSTRAINT "listing_tour_scenes_broker_id_brokers_id_fk" FOREIGN KEY ("broker_id") REFERENCES "public"."brokers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "listing_tour_scenes" ADD CONSTRAINT "listing_tour_scenes_listing_id_listings_id_fk" FOREIGN KEY ("listing_id") REFERENCES "public"."listings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "listing_tour_scenes_listing_order_idx" ON "listing_tour_scenes" USING btree ("listing_id","sort_order");