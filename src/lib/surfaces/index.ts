// M7 surfaces. They call the runner and the runtime only (see docs/contracts.md).
export { createMcpServer, formatOutcome, type McpPrincipal } from "./mcp";
export { memberCtx, shellView, chatView, approvalsView, activityView, briefEditView, briefChangesFromForm, brainView, STALE_AFTER_DAYS, type QualityCheck, type ActivityItem, type ChatMessage, type ApprovalOutcome, type RunState, type Shell } from "./web";
