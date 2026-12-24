// M7 surfaces. They call the runner and the runtime only (see docs/contracts.md).
export { createMcpServer, formatOutcome, type McpPrincipal } from "./mcp";
export { memberCtx, shellView, chatView, approvalsView, activityView, briefEditView, briefChangesFromForm, brainView, STALE_AFTER_DAYS, type QualityCheck, type ActivityItem, type ChatMessage, type ApprovalOutcome, type RunState, type Shell } from "./web";
export { knowledgeView, knowledgeItemView, knowledgeCardOf, VISIBILITY_LABELS, type KnowledgeCard } from "./knowledge";
export { productsView, productView, productCardOf, supplierChoicesFor, type ProductCard } from "./products";
export { beliefsView, beliefView, beliefCardOf, BELIEF_KIND_NAMES, type BeliefCard } from "./beliefs";
export { approvalSettingsView, settingCardOf, type SettingCard } from "./settings";
export { teamView, teamCardOf, ROLE_NAMES, ROLE_ABOUT } from "./team";
export { suppliersView, supplierView, supplierCardOf, type SupplierCard } from "./suppliers";
export { memoryView, memoryNoteView, tasksView, taskCardOf } from "./personal";
export { ideasView, type IdeasView } from "./brainstorm";
export { copyView, type CopyView } from "./copy";
export { pricesView, type PricesView } from "./pricing";
export { interviewsView, type InterviewsView } from "./interviews";
export { personasView, type PersonasView } from "./personas";
export { competitorsView, giveSecondLook, researchCardOf, FIELD_NAMES, type ResearchCard } from "./research";
export { connectInfo } from "./connect";
