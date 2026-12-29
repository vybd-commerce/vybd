// M3 beliefs and policy. Other modules import from "@/lib/policy" only (rule 1).
export { createPolicyEngine, loadBrandPolicy } from "./engine";
export { decide, EMPTY_POLICY, type BrandPolicy, type ClassSetting } from "./decide";
export { RULE_CHECK, bannedWordsIn, parseMoneyCents, violates, type HardRule, type RuleCheck } from "./rules";
export { createApprovalService, remindOwners, type DecidedEvent } from "./approvals";
export {
  beliefVersions,
  createBelief,
  describeCheck,
  enforceOf,
  getBelief,
  listBeliefs,
  normalizeBelief,
  pricedUnder,
  suppliersNamed,
  updateBelief,
  type Belief,
  type BeliefInput,
  type BeliefUpdate,
  type EnforceInput,
} from "./beliefs";
export {
  CLASS_RULES,
  approvalSettings,
  describeSettingChange,
  normalizeSetting,
  setApprovalSetting,
  type ClassRule,
  type ClassSettingView,
  type SettingInput,
} from "./settings";
