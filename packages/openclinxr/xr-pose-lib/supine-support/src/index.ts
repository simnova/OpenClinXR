/** Public interface of @xr-pose-lib/supine-support, a part of @openclinxr/xr-pose. */
export { alignSupineHeadToPillow, alignSupineHeadToPillowSoft, alignSupineHeadToPillowWorld, captureSupineRestHeadReference, centerSupineBodyOnDeck, clearSupineRestHeadReference, holdSupinePlantFrame, liftSupineBodyAboveDeck, lowerSupineBodyOntoDeck, reapplySupineRestHeadToStoredPillow, settleSupineFloatOntoDeck } from "./hob-body-align.js";
export { measureBackToDeckGap, measureHeadPillowGapMeters, measurePelvisOnSeat, measureSeatClearanceMeters, readBackSectionPlane, settleSupineOntoBackSection, settleSupineOntoBackSectionPreservingSeat } from "./hob-contact-metrics.js";
export { findSupineBone, raiseSupineFeetOntoSeat, reapplyStoredSupineFootFlex } from "./hob-extremity-flex.js";
export { collectJointNames, findBonesBySanitisedName, resolveRotationMap, sanitiseBoneName } from "./pose-bone-runtime.js";
export type { RigIndex } from "./rig-index.js";
export { rigIndex, withRigIndex } from "./rig-index.js";
export type { SupineSupportPlane, SupineSupportRegion } from "./supine-support-contact.js";
export { BUILT_STRETCHER_RAIL_INNER_HALF_WIDTH_METERS, makeSupineSupportPlanes, measureSupineSupportGaps, measureSupineSupportRegions, settleSupineSupportRegions } from "./supine-support-contact.js";
