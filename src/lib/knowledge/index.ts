// M2 brand knowledge. Phase 0 has the brief only; search, uploads and promotion arrive in Phase 1.
export {
  BRIEF_FIELDS,
  BRIEF_LABELS,
  REQUIRED_FOR_USABLE,
  briefFieldsSchema,
  getBrief,
  isFilled,
  isUsable,
  mergeBrief,
  missingFields,
  type BriefChange,
  type BriefFieldKey,
  type BriefFields,
  type BriefVersion,
} from "./brief";
// P0-17: the Phase 0 stand-in for search, uploads and promotion. Phase 1 replaces it behind KnowledgeService.
export { createFakeKnowledge, approxTokens, type FakeKnowledge, type KnowledgeItem, type KnowledgeSeed } from "./fake";
