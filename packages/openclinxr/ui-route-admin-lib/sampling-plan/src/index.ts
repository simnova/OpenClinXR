/** Public interface of @ui-route-admin-lib/sampling-plan, a part of @openclinxr/ui-route-admin. */
export { buildSamplingPlan, createSamplingPlanActivationReview, decideSamplingPlanActivation, persistSamplingPlanActivation } from "./blueprint-coverage/evaluate.js";
export type { BuildSamplingPlanInput, SamplingPlan, SamplingPlanActivationPersistFailure, SamplingPlanActivationRecord, SamplingPlanCoverage, SamplingPlanCoverageDimension, SamplingPlanCoverageMatrixRow, SamplingPlanCoverageRequirement, SamplingPlanScenarioRevision, SamplingPlanSubstitution } from "./blueprint-coverage/sampling-plan-types.js";
export { samplingPlanCoverageDimensions } from "./blueprint-coverage/sampling-plan-types.js";
