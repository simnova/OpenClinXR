/** Public interface of @xr-capacity-lib/core, a part of @openclinxr/xr-capacity. */
export { makeMetric, makeRun } from "./factories.js";
export { HOST_LIMITS, planCampaign, runHostWorkloads } from "./host.js";
export { summarizeMetric } from "./metric-summary.js";
export { compareRuns, evaluateRun } from "./reducers.js";
export { array, choice, integer, number, object, text, unique } from "./schema-primitives.js";
export { parseRunRecord, validateRunRecord } from "./schema.js";
export { makeFixtureCampaign, runFixtureCampaign } from "./fixtures.js";
export type { AxisValue, CapacityMetric, CapacityRun, MetricSample } from "./types.js";
