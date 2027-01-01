// M5 tools. Every tool an agent can call is listed here; the registry is built from this list (rule 3).
import { BELIEF_TOOLS } from "./beliefs";
import { BRIEF_TOOLS } from "./brief";
import { KNOWLEDGE_TOOLS } from "./knowledge";
import { MEMORY_TOOLS } from "./memory";
import { PRODUCT_TOOLS } from "./products";
import { BRAINSTORM_TOOLS } from "./brainstorm";
import { COPY_TOOLS } from "./copy";
import { POSITIONING_TOOLS } from "./positioning";
import { PRICING_TOOLS } from "./pricing";
import { SOURCING_TOOLS } from "./sourcing";
import { INTERVIEW_TOOLS } from "./interviews";
import { JOB_TOOLS } from "./jobs";
import { WORK_TOOLS } from "./work";
import { PERSONA_TOOLS } from "./personas";
import { MARKET_TOOLS } from "./market";
import { RESEARCH_TOOLS } from "./research";
import { setApprovalSettingTool } from "./settings";
import { SUPPLIER_TOOLS } from "./suppliers";
import { TASK_TOOLS } from "./tasks";
import { TEAM_TOOLS } from "./team";
import { fetchUrl } from "./web";

export const TOOLS = [...BRIEF_TOOLS, ...BELIEF_TOOLS, ...KNOWLEDGE_TOOLS, ...PRODUCT_TOOLS, ...SUPPLIER_TOOLS, setApprovalSettingTool, ...TEAM_TOOLS, ...MEMORY_TOOLS, ...TASK_TOOLS, ...RESEARCH_TOOLS, ...BRAINSTORM_TOOLS, ...COPY_TOOLS, ...PRICING_TOOLS, ...SOURCING_TOOLS, ...INTERVIEW_TOOLS, ...PERSONA_TOOLS, ...MARKET_TOOLS, ...POSITIONING_TOOLS, ...JOB_TOOLS, ...WORK_TOOLS, fetchUrl];
// P0-17: jobs stand-in (state machine + price list). Phase 1 replaces it behind JobService.
export { createFakeJobs, type FakeJobs } from "./jobs-fake";
