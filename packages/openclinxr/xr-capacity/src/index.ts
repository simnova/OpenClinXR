/** Shared capacity evidence validation, scoped adjudication and bounded host workloads. */

export { makeMetric, makeRun } from "./factories.js";
export { runFixtureCampaign } from "./fixtures.js";
export { HOST_LIMITS, planCampaign, runHostWorkloads } from "./host.js";
export { summarizeMetric } from "./metric-summary.js";
export {
  compareRuns,
  evaluateRun,
} from "./reducers.js";
export {
  parseRunRecord,
} from "./schema.js";
export type {
  CapacityMetric,
  CapacityRun,
} from "./types.js";
