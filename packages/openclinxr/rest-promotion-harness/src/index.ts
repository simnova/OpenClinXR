/**
 * Scenario-promotion proof harness for `@openclinxr/rest` (surface S4 split).
 *
 * VERIFICATION side-car: in-process dispatch, promotion-path inspection, and bank-baseline
 * measurement that drive rest's real routes through a harness context the app supplies. This
 * package depends on rest through its exports map; rest does not depend on this package.
 * The boundary is pinned by `rest-promotion-harness-is-a-side-car-of-rest.test.ts` in
 * `@openclinxr/architecture-rules`.
 */

export {
  measureBankBaseline,
  PRE_FIX_ARTIFACT_RELATIVE_PATH,
  writePreFixArtifact,
} from "./scenario-promotion-baseline.js";
export type { HonoLikeApp, LearnerScenarioResolver } from "./scenario-promotion-io.js";
export {
  createInProcessDispatcher,
  IN_PROCESS_ORIGIN as PROMOTION_IN_PROCESS_ORIGIN,
  REVIEW_GATES as PROMOTION_REVIEW_GATES,
} from "./scenario-promotion-io.js";
export {
  CONTROL_SCENARIO_ID,
  inspectScenarioPromotionPath,
  inspectStageZeroStaysBlocking,
  PROMOTED_SCENARIO_ID,
} from "./scenario-promotion-path.js";
