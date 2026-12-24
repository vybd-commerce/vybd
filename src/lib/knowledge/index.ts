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
export { createFakeKnowledge, approxTokens, type FakeKnowledge, type KnowledgeItem, type KnowledgeSeed } from "./fake";
export {
  chunkText,
  createItem,
  deleteItem,
  fileForDownload,
  getItem,
  listItems,
  searchItems,
  similarTitles,
  staleCount,
  staleWhy,
  KNOWLEDGE_STALE_AFTER_DAYS,
  stageFile,
  STAGED_FILE_GRACE_MS,
  sweepStagedFiles,
  titlesOf,
  toTsQuery,
  updateItem,
  visibleTo,
  type ItemChange,
  type ItemDetail,
  type ItemFile,
  type ItemSummary,
  type ItemVisibility,
  type KnowledgeHit,
  type KnowledgeKind,
  type NewItem,
} from "./store";
export { ACCEPTED, extractText, kindOf, MAX_TEXT_CHARS, MAX_UPLOAD_BYTES, mimeOf, UploadError, type FileKind } from "./extract";
