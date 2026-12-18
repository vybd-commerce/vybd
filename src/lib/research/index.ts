// M4 research: claims a person's own Claude finds, checked on our server before the owner can add them to the brain.
export {
  checkClaims,
  COMPETITOR_FIELDS,
  DECLINED_CLAIM_DAYS,
  UNSENT_CLAIM_DAYS,
  normalize,
  numbersOf,
  quoteOnPage,
  RESEARCH_KINDS,
  shelfLifeOf,
  siteOf,
  type BrainFact,
  type CheckResult,
  type ClaimToCheck,
  type CompetitorField,
  type ResearchKind,
} from "./checks";
export { fetchPage, htmlToText, isPrivateAddress, type PageResult } from "./fetch-page";
export { METHODS } from "./method";
export { loadPages, sourceProblem } from "./sources";
export {
  addFact,
  brainFactsFor,
  getClaims,
  listClaims,
  deleteClaims,
  listCompetitors,
  proposalsOf,
  saveClaims,
  stateOf,
  storeChecks,
  sweepResearchClaims,
  type ClaimRow,
  type ClaimState,
  type CompetitorRecord,
  type NewClaim,
} from "./store";
export { flaggedOf, lookersFor, recordReview, researchGate, REVIEW_OPEN_AFTER_HOURS, reviewersOf, reviewsOf, secondLookFor, setReviewers, waitingForMyLook, type SecondLook } from "./review";
