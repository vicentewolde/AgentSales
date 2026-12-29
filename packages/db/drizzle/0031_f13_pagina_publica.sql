ALTER TABLE "listings" ADD COLUMN "page_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "listings" ADD COLUMN "page_slug" text;--> statement-breakpoint
ALTER TABLE "listings" ADD COLUMN "page_tour_url" text;--> statement-breakpoint
ALTER TABLE "listings" ADD COLUMN "page_aerial_media_id" uuid;--> statement-breakpoint
ALTER TABLE "listings" ADD COLUMN "page_area" jsonb;--> statement-breakpoint
ALTER TABLE "listings" ADD CONSTRAINT "listings_page_aerial_media_id_media_id_fk" FOREIGN KEY ("page_aerial_media_id") REFERENCES "public"."media"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "listings" ADD CONSTRAINT "listings_page_slug_unique" UNIQUE("page_slug");--> statement-breakpoint
ALTER TABLE "listings" ADD CONSTRAINT "listings_page_slug_format" CHECK ("listings"."page_slug" IS NULL OR (char_length("listings"."page_slug") BETWEEN 3 AND 60 AND "listings"."page_slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'));