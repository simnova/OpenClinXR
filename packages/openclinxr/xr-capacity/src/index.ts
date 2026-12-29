/** Shared capacity evidence validation, scoped adjudication and bounded host workloads. */

export { makeMetric, makeRun } from "@xr-capacity-lib/core";
export { makeFixtureCampaign, runFixtureCampaign } from "@xr-capacity-lib/core";
export { HOST_LIMITS, planCampaign, runHostWorkloads } from "@xr-capacity-lib/core";
export { summarizeMetric } from "@xr-capacity-lib/core";
export {
  compareRuns,
  evaluateRun,
} from "@xr-capacity-lib/core";
export {
  parseRunRecord,
} from "@xr-capacity-lib/core";
export type {
  CapacityMetric,
  CapacityRun,
} from "@xr-capacity-lib/core";
