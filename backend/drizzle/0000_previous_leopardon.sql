CREATE TABLE "audit_event" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"actor_type" text NOT NULL,
	"actor_id" uuid,
	"actor_label" text NOT NULL,
	"source_ip" "inet",
	"user_agent" text,
	"action" text NOT NULL,
	"resource_type" text,
	"resource_id" text,
	"account_id" uuid,
	"outcome" text NOT NULL,
	"metadata" jsonb,
	"request_id" uuid
);
