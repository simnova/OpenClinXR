/** Public interface of @xr-scene-lib/built-bundle, a part of @openclinxr/xr-scene. */
export type { BuiltBundleActorManifest, BuiltBundleManifestBody, BuiltBundlePlay, BuiltLayout } from "./built-bundle-resolve.js";
export { LEARNER_REFUSAL_MESSAGE, REFUSAL_FALLBACK, resolveBuiltBundlePlay } from "./built-bundle-resolve.js";
export { builtBundleGlbUrlForActor, synthesizeLearnerBundleFromBuiltBundle } from "./synthesize-learner-bundle.js";
