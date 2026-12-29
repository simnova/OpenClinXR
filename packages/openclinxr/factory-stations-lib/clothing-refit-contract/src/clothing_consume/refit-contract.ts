/**
 * Refit contract field filters for clothing_consume plans.
 * Split from run.ts so the validated plan input's refit fields pass through
 * to the baker plan in one place.
 */

const REFIT_FIELDS = [
  "garmentSourceHash",
  "bodyIdentity",
  "bindingTopologyId",
  "bodyDefinition",
  "licenseToken",
  "licenseSource",
  "skinTone",
  "topologyPreserved",
  "uvPreserved",
  "displacementMeanM",
  "displacementMaxM",
  "refusalReason",
] as const;

/** Refit contract fields that were present on the validated plan input. */
export function refitContractFrom(value: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of REFIT_FIELDS) {
    if (value[key] !== undefined) out[key] = value[key];
  }
  return out;
}

const RIG_REFIT_FIELDS = [
  "refitGlbPath",
  "refitReportPath",
  "clipSourceGlbPath",
] as const;

/** Rig-refit expansion fields that were present on the validated plan input. */
export function rigRefitContractFrom(value: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of RIG_REFIT_FIELDS) {
    if (value[key] !== undefined) out[key] = value[key];
  }
  return out;
}
