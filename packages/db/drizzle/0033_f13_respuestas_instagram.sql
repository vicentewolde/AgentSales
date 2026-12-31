CREATE TYPE "public"."ig_conversation_state" AS ENUM('auto', 'human');--> statement-breakpoint
CREATE TYPE "public"."ig_event_origin" AS ENUM('webhook', 'poll', 'simulate');--> statement-breakpoint
CREATE TYPE "public"."ig_message_direction" AS ENUM('in', 'out');--> statement-breakpoint
CREATE TYPE "public"."ig_message_kind" AS ENUM('comment', 'dm', 'echo', 'private_reply', 'dm_reply', 'handoff');--> statement-breakpoint
CREATE TYPE "public"."ig_message_status" AS ENUM('received', 'processed', 'skipped', 'simulated', 'sending', 'sent', 'failed', 'outcome_unknown');--> statement-breakpoint
CREATE TYPE "public"."ig_skip_reason" AS ENUM('cap', 'conversation_cap', 'duplicate', 'window_expired', 'comment_too_old', 'page_off', 'trigger_off', 'own_account', 'human_conversation', 'replies_off');--> statement-breakpoint
CREATE TYPE "public"."publish_mode" AS ENUM('dry-run', 'live');--> statement-breakpoint
ALTER TYPE "public"."lead_source" ADD VALUE 'instagram';--> statement-breakpoint
CREATE TABLE "ig_conversations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"broker_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"igsid_hash" text NOT NULL,
	"igsid_encrypted" text NOT NULL,
	"username_encrypted" text,
	"lead_id" uuid,
	"listing_id" uuid,
	"state" "ig_conversation_state" DEFAULT 'auto' NOT NULL,
	"human_since" timestamp with time zone,
	"last_inbound_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ig_keyword_triggers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"broker_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"listing_id" uuid NOT NULL,
	"keyword" text NOT NULL,
	"media_external_id" text,
	"reply_text" text,
	"enabled" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ig_keyword_triggers_keyword_format" CHECK ("ig_keyword_triggers"."keyword" ~ '^[a-z0-9]{2,30}$'),
	CONSTRAINT "ig_keyword_triggers_reply_text_len" CHECK ("ig_keyword_triggers"."reply_text" IS NULL OR char_length("ig_keyword_triggers"."reply_text") <= 600)
);
--> statement-breakpoint
CREATE TABLE "ig_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"broker_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"conversation_id" uuid,
	"reply_to_id" uuid,
	"direction" "ig_message_direction" NOT NULL,
	"kind" "ig_message_kind" NOT NULL,
	"origin" "ig_event_origin",
	"external_id" text,
	"media_external_id" text,
	"trigger_id" uuid,
	"listing_id" uuid,
	"intent" text,
	"text_in_encrypted" text,
	"text_out" text,
	"mode" "publish_mode",
	"status" "ig_message_status" NOT NULL,
	"skip_reason" "ig_skip_reason",
	"error_code" text,
	"llm_usage" jsonb,
	"occurred_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "platform_accounts" ADD COLUMN "replies_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "platform_accounts" ADD COLUMN "replies_daily_cap" integer DEFAULT 30 NOT NULL;--> statement-breakpoint
ALTER TABLE "platform_accounts" ADD COLUMN "replies_leads_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "platform_accounts" ADD COLUMN "replies_signature" text;--> statement-breakpoint
ALTER TABLE "ig_conversations" ADD CONSTRAINT "ig_conversations_broker_id_brokers_id_fk" FOREIGN KEY ("broker_id") REFERENCES "public"."brokers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ig_conversations" ADD CONSTRAINT "ig_conversations_account_id_platform_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."platform_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ig_conversations" ADD CONSTRAINT "ig_conversations_lead_id_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."leads"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ig_conversations" ADD CONSTRAINT "ig_conversations_listing_id_listings_id_fk" FOREIGN KEY ("listing_id") REFERENCES "public"."listings"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ig_keyword_triggers" ADD CONSTRAINT "ig_keyword_triggers_broker_id_brokers_id_fk" FOREIGN KEY ("broker_id") REFERENCES "public"."brokers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ig_keyword_triggers" ADD CONSTRAINT "ig_keyword_triggers_account_id_platform_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."platform_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ig_keyword_triggers" ADD CONSTRAINT "ig_keyword_triggers_listing_id_listings_id_fk" FOREIGN KEY ("listing_id") REFERENCES "public"."listings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ig_messages" ADD CONSTRAINT "ig_messages_broker_id_brokers_id_fk" FOREIGN KEY ("broker_id") REFERENCES "public"."brokers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ig_messages" ADD CONSTRAINT "ig_messages_account_id_platform_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."platform_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ig_messages" ADD CONSTRAINT "ig_messages_conversation_id_ig_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."ig_conversations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ig_messages" ADD CONSTRAINT "ig_messages_reply_to_id_ig_messages_id_fk" FOREIGN KEY ("reply_to_id") REFERENCES "public"."ig_messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ig_messages" ADD CONSTRAINT "ig_messages_trigger_id_ig_keyword_triggers_id_fk" FOREIGN KEY ("trigger_id") REFERENCES "public"."ig_keyword_triggers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ig_messages" ADD CONSTRAINT "ig_messages_listing_id_listings_id_fk" FOREIGN KEY ("listing_id") REFERENCES "public"."listings"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ig_conversations_account_igsid_unique" ON "ig_conversations" USING btree ("account_id","igsid_hash");--> statement-breakpoint
CREATE INDEX "ig_conversations_broker_state_idx" ON "ig_conversations" USING btree ("broker_id","state");--> statement-breakpoint
CREATE UNIQUE INDEX "ig_keyword_triggers_listing_account_unique" ON "ig_keyword_triggers" USING btree ("listing_id","account_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ig_keyword_triggers_keyword_unique" ON "ig_keyword_triggers" USING btree ("account_id","keyword",coalesce("media_external_id", ''));--> statement-breakpoint
CREATE INDEX "ig_keyword_triggers_broker_idx" ON "ig_keyword_triggers" USING btree ("broker_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ig_messages_account_direction_external_unique" ON "ig_messages" USING btree ("account_id","direction","external_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ig_messages_reply_to_unique" ON "ig_messages" USING btree ("reply_to_id");--> statement-breakpoint
CREATE INDEX "ig_messages_broker_created_idx" ON "ig_messages" USING btree ("broker_id","created_at");--> statement-breakpoint
CREATE INDEX "ig_messages_account_created_idx" ON "ig_messages" USING btree ("account_id","created_at");--> statement-breakpoint
CREATE INDEX "ig_messages_conversation_idx" ON "ig_messages" USING btree ("conversation_id");--> statement-breakpoint
CREATE INDEX "ig_messages_trigger_idx" ON "ig_messages" USING btree ("trigger_id");--> statement-breakpoint
CREATE INDEX "ig_messages_text_in_idx" ON "ig_messages" USING btree ("created_at") WHERE "ig_messages"."text_in_encrypted" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "platform_accounts" ADD CONSTRAINT "platform_accounts_replies_daily_cap" CHECK ("platform_accounts"."replies_daily_cap" BETWEEN 1 AND 200);