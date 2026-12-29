/** Public interface of @xr-scene-lib/hair-loading, a part of @openclinxr/xr-scene. */

export { assertLoopbackAbsoluteUrl, isAbsoluteHttpUrl } from "./loopback-url.js";
export { buildAdvancedEnvData } from "./strand-hair/advanced-env.js";
export type { StrandHairAttachment } from "./strand-hair/attach-strand-hair.js";
export { attachStrandHair } from "./strand-hair/attach-strand-hair.js";
export type { LoadBundleStrandHairOptions } from "./strand-hair/load-bundle-strand-hair.js";
export { loadBundleStrandHair } from "./strand-hair/load-bundle-strand-hair.js";
export { caseHairPigmentForActor, loadStrandHair } from "./strand-hair/load-strand-hair.js";
