/**
 * Public interface of @openclinxr/case-approval.
 *
 * Named lists, not `export *`. A star republishes a module wholesale, so a symbol added inside
 * becomes public with nobody deciding it should be. Extracted from `@openclinxr/rest` (SP3,
 * 2026-12-28): the rest HTTP routes, the promotion harness, tools and apps tests consume
 * these symbols, and this package is strict under the recursive public-interface rules
 * (absent from the existing-packages manifest, so automatically new) — every name below
 * must keep a non-test consumer outside this package, and tests import this package only
 * through this public entry. Internal helpers (evidence-prefix constants and error
 * messages, decision-derivation helpers, bundle hashing and snapshot internals, the
 * small sink/record shapes the approval rules read, and the default runs directory)
 * stay in their implementation modules unpublished; tests that need a value the public
 * functions already produce derive it from those functions.
 */
export {
  LEARNER_NOT_READY_MESSAGE,
  LOD_TIERS,
  PRECISE_REFUSAL_MESSAGES,
  completeBundleIdentityForScenario,
  pinFromDecisions,
  projectLodManifestForLearner,
  resolveBundleForScenario,
  runsDirOf,
  verifyRef,
  type BundleFileRef,
  type Resolution,
  type ResolvedActor,
  type ServedLayout,
} from "./built-bundle-resolution.js";
export {
  authoredScenarioContentIdentity,
  bindBuiltBundleIdentityToReviewDecision,
  bindScenarioReviewDecisionToAuthoredIdentity,
  childSafetyApprovalProblems,
  coerceAuthoredScenarioWrite,
  coerceAuthoredScenarioWriteAgainstStore,
  findBankFixtureScenario,
  pediatricianClinicalApprovalCounts,
  pediatricianSignoffProblemForScenario,
  persistAuthoredScenarioReviewPromotion,
} from "./scenario-review-promotion.js";
