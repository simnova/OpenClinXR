/**
 * Public package-viseme subpath: face rig, gaze, and jaw/morph viseme drives
 * for package consumers (consumer-driven contracts, class "package").
 *
 * Narrow re-export — only the symbols real package consumers bind.
 * Apps/ui-xr keeps "."; tools and evidence use their own entrypoints.
 */

export type {
  UiXrExpressionEmotion,
  UiXrExpressionWeights,
} from "./actor-turn-plan-consumption.js";
export { expressionWeightsForEmotion } from "./actor-turn-plan-consumption.js";
export { applyBlinkClosureToRoot } from "./blink-runtime-wire.js";
export { applyGazeToHumanoid } from "./gaze-drives-eyes.js";
export { applyLipBoneRoundingToRoot, LIP_ROUNDING_TABLE, lipRoundingScales } from "./lip-bone-rounding.js";
export {
  LIP_PURSE_ACTOR_GAINS,
  LIP_PURSE_TABLE,
  lipPurseActorIdOf,
  lipPurseWeights,
} from "./lip-purse-rounding.js";
export {
  createGnmExpressionBridge,
  type GnmExpressionBridge,
  type GnmExpressionBridgeOptions,
  type GnmExpressionBridgeUpdate,
} from "./gnm-expression-runtime-bridge.js";
export { cachedDictLowerSet, cachedDictNames, cachedResolveMorphTarget } from "./morph-dict-cache.js";
export { actorRigIndex } from "./rig-index-scope.js";
export {
  collectResolvedMorphTargets,
  MOUTH_OPEN_CAP,
} from "./viseme-morph-apply.js";
export type { SpeechSlotLike } from "./viseme-runtime-wire.js";
export {
  applyGeneratedScalarVisemeToRoot,
  applyNamedSpeechVisemes,
} from "./viseme-runtime-wire.js";
export type { PhonemeCue } from "./viseme-timeline-drive.js";
