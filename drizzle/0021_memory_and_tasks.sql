CREATE TYPE "public"."task_status" AS ENUM('open', 'done', 'cancelled');--> statement-breakpoint
ALTER TYPE "public"."action_class" ADD VALUE 'personal';--> statement-breakpoint
CREATE TABLE "memories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"brand_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"title" text,
	"text" text NOT NULL,
	"saved_by" "actor_kind" DEFAULT 'person' NOT NULL,
	"promoted_item_id" uuid,
	"promoted_at" timestamp,
	"tsv" "tsvector" GENERATED ALWAYS AS (setweight(to_tsvector('english', coalesce(title, '')), 'A') || to_tsvector('english', text)) STORED NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tasks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"brand_id" uuid NOT NULL,
	"title" text NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	"status" "task_status" DEFAULT 'open' NOT NULL,
	"created_by" text,
	"assignee_id" text,
	"created_via" "actor_kind" DEFAULT 'person' NOT NULL,
	"due_on" date,
	"parent_id" uuid,
	"depth" integer DEFAULT 0 NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"done_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "memories" ADD CONSTRAINT "memories_brand_id_brands_id_fk" FOREIGN KEY ("brand_id") REFERENCES "public"."brands"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memories" ADD CONSTRAINT "memories_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memories" ADD CONSTRAINT "memories_promoted_item_id_knowledge_items_id_fk" FOREIGN KEY ("promoted_item_id") REFERENCES "public"."knowledge_items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_brand_id_brands_id_fk" FOREIGN KEY ("brand_id") REFERENCES "public"."brands"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_assignee_id_users_id_fk" FOREIGN KEY ("assignee_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_parent_id_tasks_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."tasks"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "memories_owner_idx" ON "memories" USING btree ("brand_id","user_id","updated_at");--> statement-breakpoint
CREATE INDEX "memories_tsv_idx" ON "memories" USING gin ("tsv");--> statement-breakpoint
CREATE INDEX "tasks_assignee_idx" ON "tasks" USING btree ("brand_id","assignee_id","status");--> statement-breakpoint
CREATE INDEX "tasks_creator_idx" ON "tasks" USING btree ("brand_id","created_by","status");--> statement-breakpoint
CREATE INDEX "tasks_parent_idx" ON "tasks" USING btree ("parent_id");--> statement-breakpoint
-- Private memory: a row is visible only inside its brand AND only to the person it belongs to. Not even the brand's
-- owner can read someone else's memory; sharing a note goes through promote_memory, which the owner approves.
ALTER TABLE memories ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE memories FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY brand_isolation ON memories FOR ALL USING (brand_id = app_brand_id()) WITH CHECK (brand_id = app_brand_id());
--> statement-breakpoint
CREATE POLICY own_memory ON memories AS RESTRICTIVE FOR ALL USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
--> statement-breakpoint
-- Tasks: seen only by the people on them, the one who gave it and the one doing it. A new task is always given by
-- the person making it.
ALTER TABLE tasks ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE tasks FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY brand_isolation ON tasks FOR ALL USING (brand_id = app_brand_id()) WITH CHECK (brand_id = app_brand_id());
--> statement-breakpoint
CREATE POLICY people_on_task ON tasks AS RESTRICTIVE FOR SELECT USING (created_by = app_user_id() OR assignee_id = app_user_id());
--> statement-breakpoint
CREATE POLICY people_on_task_insert ON tasks AS RESTRICTIVE FOR INSERT WITH CHECK (created_by = app_user_id());
--> statement-breakpoint
CREATE POLICY people_on_task_update ON tasks AS RESTRICTIVE FOR UPDATE USING (created_by = app_user_id() OR assignee_id = app_user_id());
--> statement-breakpoint
CREATE POLICY people_on_task_delete ON tasks AS RESTRICTIVE FOR DELETE USING (created_by = app_user_id());
