// M7 surfaces. They call the runner and the runtime only (see docs/contracts.md).
export { createMcpServer, type McpPrincipal } from "./mcp";
export { memberCtx, shellView, chatView, approvalsView, activityView, briefEditView, briefChangesFromForm, brainView, STALE_AFTER_DAYS, type QualityCheck, type ActivityItem, type ChatMessage, type ApprovalOutcome, type RunState, type Shell } from "./web";
export { knowledgeView, knowledgeItemView, VISIBILITY_LABELS, type KnowledgeCard } from "./knowledge";
export { productsView, productView, supplierChoicesFor, type ProductCard } from "./products";
export { beliefsView, beliefView, BELIEF_KIND_NAMES, type BeliefCard } from "./beliefs";
export { approvalSettingsView, type SettingCard } from "./settings";
export { teamView, ROLE_NAMES, ROLE_ABOUT } from "./team";
export { suppliersView, supplierView, type SupplierCard } from "./suppliers";
export { memoryView, tasksView } from "./personal";
export { ideasView, type IdeasView } from "./brainstorm";
export { copyView, type CopyView } from "./copy";
export { pricesView, type PricesView } from "./pricing";
export { interviewsView, type InterviewsView } from "./interviews";
export { personasView, type PersonasView } from "./personas";
export { competitorsView, giveSecondLook, FIELD_NAMES, type ResearchCard } from "./research";
export { connectInfo } from "./connect";
