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
} from "@xr-dialogue-lib/actor-turn-playback";
export { expressionWeightsForEmotion } from "@xr-dialogue-lib/actor-turn-playback";
export { applyBlinkClosureToRoot } from "@xr-dialogue-lib/viseme-runtime";
export { applyGazeToHumanoid } from "./gaze-drives-eyes.js";
export { applyLipBoneRoundingToRoot, lipRoundingScales } from "@xr-dialogue-lib/viseme-core";
export {
  lipPurseActorIdOf,
  lipPurseWeights,
} from "@xr-dialogue-lib/viseme-core";
export {
  createGnmExpressionBridge,
  type GnmExpressionBridge,
  type GnmExpressionBridgeOptions,
  type GnmExpressionBridgeUpdate,
} from "@xr-dialogue-lib/gnm-expression";
export { cachedDictLowerSet, cachedDictNames, cachedResolveMorphTarget } from "@xr-dialogue-lib/viseme-core";
export { actorRigIndex } from "@xr-dialogue-lib/viseme-core";
export {
  collectResolvedMorphTargets,
  MOUTH_OPEN_CAP,
} from "@xr-dialogue-lib/viseme-core";
export type { SpeechSlotLike } from "@xr-dialogue-lib/viseme-runtime";
export {
  applyGeneratedScalarVisemeToRoot,
  applyNamedSpeechVisemes,
} from "@xr-dialogue-lib/viseme-runtime";
export type { PhonemeCue } from "@xr-dialogue-lib/viseme-core";
