/** Public interface of @model-vetting-lib/gnm-clinical-expression, a part of @openclinxr/model-vetting. */
export type {
  GnmClinicalExpressionSafetyCandidate,
  GnmClinicalExpressionSafetyReport,
  GnmCompactWebXrMorphBudget,
} from "./gnm-clinical-expression.js";
export {
  GNM_CLINICAL_TONGUE_CLEARANCE_MIN_MM,
  buildCompactWebXrMorphBudget,
  buildGnmClinicalExpressionCatalog,
  estimateGnmTongueClearanceMm,
  validateClinicalExpressionSafety,
} from "./gnm-clinical-expression.js";
