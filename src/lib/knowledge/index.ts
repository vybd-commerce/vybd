// M2 brand knowledge: the brief, and knowledge items with versions and full-text search (store.ts).
export { INTERVIEW_METHOD_BRIEF } from "./interview";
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
export { createFakeKnowledge, type FakeKnowledge, type KnowledgeItem, type KnowledgeSeed } from "./fake";
export {
  createItem,
  currentItemsTitled,
  deleteItem,
  fileForDownload,
  getItem,
  listItems,
  searchItems,
  similarTitles,
  staleCount,
  stageFile,
  sweepStagedFiles,
  titlesOf,
  toTsQuery,
  updateItem,
  type ItemChange,
  type ItemDetail,
  type ItemFile,
  type ItemSummary,
  type ItemVisibility,
  type KnowledgeHit,
  type KnowledgeKind,
  type NewItem,
} from "./store";
export { ACCEPTED, extractText, mimeOf, UploadError, type FileKind } from "./extract";
