/** Public interface of @xr-dialogue-lib/viseme-core, a part of @openclinxr/xr-dialogue. */
export { CONTACT_ATTACK_S, CONTACT_RELEASE_S, contactEnvelope, contactSmoothstep } from "./contact-envelope.js";
export { applyLipBoneRoundingToRoot, lipRoundingScales } from "./lip-bone-rounding.js";
export { applyLipPurseToRoot, lipPurseActorIdOf, lipPurseWeights } from "./lip-purse-rounding.js";
export { cachedDictLowerSet, cachedDictNames, cachedResolveMorphIndex, cachedResolveMorphTarget } from "./morph-dict-cache.js";
export { compensatedSampleTimeS } from "./prepared-cue-lead.js";
export { actorRigIndex } from "./rig-index-scope.js";
export { applyUpperLipRaiseToRoot } from "./upper-lip-raise.js";
export { mapDialoguePhonemeToArkit, mapDialoguePhonemesToCues } from "./viseme-dwell.js";
export { applyPreparedLipDynamics, createLipDynamicsSampler, lipDynamicsConstants } from "./viseme-lip-dynamics.js";
export type { MorphTargetLike } from "./viseme-morph-apply.js";
export { JAW_TEETH_GAIN, LIP_VISEME_GAIN, MOUTH_OPEN_CAP, applyLipVisemeWeights, applyVisemeWeights, collectResolvedMorphTargets, resolveMorphIndex } from "./viseme-morph-apply.js";
export type { PhonemeCue, VisemeFrame } from "./viseme-timeline-drive.js";
export { JAW_OPEN_TEETH_CLEAR_RADIANS, driveVisemeTimeline, frameDurationSeconds, jawOpenRadiansForPhoneme, totalTimelineDurationSeconds } from "./viseme-timeline-drive.js";
export { sha1Hex, utteranceIdForText } from "./viseme-utterance-hash.js";
