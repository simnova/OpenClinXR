/** Public interface of @asset-registry-lib/bedside-geometry, a part of @openclinxr/asset-registry. */
export type { ClearanceViolation, MeasuredObstacle, WorldAabb } from "./bedside-clearance.js";
export { STANDING_BODY_HEIGHT_METERS, STANDING_FOOTPRINT_RADIUS_METERS, bedsideClearanceViolations } from "./bedside-clearance.js";
export type { BedsideTarget, SupportBounds, Vector3 } from "./bedside-target.js";
export { BEDSIDE_STANDOFF_METERS, ED_STRETCHER_DECK_BOUNDS, bedsideClinicianPlacement, bedsideTargetForClinician, headingRadiansToward } from "./bedside-target.js";
export { centreOf, screenNormal } from "./screen-normal.js";
