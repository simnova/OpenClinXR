/**
 * Public interface of @exam-assembly-lib/encounter-bundle-pins, a part of @openclinxr/exam-assembly.
 *
 * Named lists, not `export *`. Extracted from `@openclinxr/exam-assembly` (RI8):
 * pinning one opaque promoted encounter bundle per station (eligibility and
 * identity checks, fail-closed blockers) moved here; the owner's
 * assemble-exam-form-with-pinned-bundles consumes these names in production.
 * This package is strict under the recursive public-interface rules (absent
 * from the existing-packages manifest in architecture-rules, so automatically
 * new) — every name below must keep a non-test consumer outside this package,
 * and tests import this package only through this public entry.
 */
export { pinExamStationEncounterBundles } from "./encounter-bundle-selection/pin-station-bundles.js";
export type { ExamStationBundlePinTarget, ExamStationEncounterBundlePin, ExamStationEncounterBundlePinNotEvidenceFor, PinExamStationEncounterBundlesInput, PinExamStationEncounterBundlesRefusal, PinExamStationEncounterBundlesResult, PinExamStationEncounterBundlesSuccess, PromotedEncounterBundleCatalogEntry, PromotedEncounterBundleRuntimeEligibility } from "./encounter-bundle-selection/types.js";
export { examStationEncounterBundlePinClaimScope, examStationEncounterBundlePinNotEvidenceFor } from "./encounter-bundle-selection/types.js";
