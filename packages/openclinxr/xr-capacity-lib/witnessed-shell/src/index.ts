/** Public interface of @xr-capacity-lib/witnessed-shell, a part of @openclinxr/xr-capacity. */
export { gradeWitnessedCohort } from "./stage1-witnessed/grading/cohort.js";
export { parseWitnessedStage1Record } from "./stage1-witnessed/grading/parse.js";
export { IMMUTABLE_TARGET_WORKLET_SHA256, WITNESSED_PROTOCOL_SHA256, gradeWitnessedRun } from "./stage1-witnessed/grading/run.js";
export type { WitnessedStage1Record, WitnessedStage1Release } from "./stage1-witnessed/grading/types.js";
export { createWitnessedStage1 } from "./stage1-witnessed/shell/controller.js";
export type { WitnessedStage1Metadata } from "./stage1-witnessed/shell/types.js";
