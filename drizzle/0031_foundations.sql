CREATE TABLE "waitlist" (
	"email" text PRIMARY KEY NOT NULL,
	"name" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"approved_at" timestamp,
	"approved_by" text
);
--> statement-breakpoint
ALTER TABLE "oauth_tokens" ADD COLUMN "connected_at" timestamp DEFAULT now() NOT NULL;--> statement-breakpoint
UPDATE "oauth_tokens" SET "connected_at" = "created_at";--> statement-breakpoint
ALTER TABLE "oauth_tokens" ADD COLUMN "last_used_at" timestamp;--> statement-breakpoint
ALTER TABLE "waitlist" ADD CONSTRAINT "waitlist_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "oauth_codes_user_client_idx" ON "oauth_codes" USING btree ("user_id","client_id");--> statement-breakpoint
CREATE INDEX "oauth_tokens_user_client_idx" ON "oauth_tokens" USING btree ("user_id","client_id");