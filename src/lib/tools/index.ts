// M5 tools. Every tool an agent can call is listed here; the registry is built from this list (rule 3).
import { BRIEF_TOOLS } from "./brief";
import { fetchUrl } from "./web";

export const TOOLS = [...BRIEF_TOOLS, fetchUrl];
export { getBrandContext, getBriefTool, proposeBriefEdit, updateBrief } from "./brief";
export { fetchUrl } from "./web";
export { STUB_PAGES } from "./web-pages";
// P0-17: jobs stand-in (state machine + price list). Phase 1 replaces it behind JobService.
export { createFakeJobs, JOB_TYPES, JOB_TRANSITIONS, type FakeJobs } from "./jobs-fake";
