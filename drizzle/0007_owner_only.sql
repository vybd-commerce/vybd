-- Owner-only brain changes (2026-12-17). Requests no longer expire: they stay open until the owner decides,
-- and the worker reminds the owner instead (0008). So the expiry sweep goes, with its owner policies.
-- Backup approvers go too: only the owner decides.
DROP FUNCTION expire_due_approvals(timestamp);
--> statement-breakpoint
DROP POLICY sweeper_expire ON approvals;
--> statement-breakpoint
DROP POLICY sweeper_expire ON actions;
--> statement-breakpoint
DROP POLICY sweeper_audit ON audit_events;
--> statement-breakpoint
ALTER TABLE "approvals" DROP CONSTRAINT "approvals_backup_approver_id_users_id_fk";
--> statement-breakpoint
ALTER TABLE "members" DROP CONSTRAINT "members_backup_approver_id_users_id_fk";
--> statement-breakpoint
ALTER TABLE "approvals" DROP COLUMN "backup_approver_id";--> statement-breakpoint
ALTER TABLE "approvals" DROP COLUMN "expires_at";--> statement-breakpoint
ALTER TABLE "members" DROP COLUMN "backup_approver_id";