/** Public interface of @xr-scene-lib/eye-optics, a part of @openclinxr/xr-scene. */
export { applyCorneaFresnel, resolveCorneaFresnelOptions } from "./eye-shader/eye-cornea-fresnel.js";
export type { LidMarginRec } from "./eye-shader/eye-lid-contact.js";
export { GLOBE_MATERIAL_RE, resolveProductEyeShading } from "./eye-shader/eye-lid-contact.js";
export type { EyeShaderOptions } from "./eye-shader/eye-parallax.js";
export { applyEyeShader, eyeShaderInstalled, resolveEyeShaderOptions } from "./eye-shader/eye-parallax.js";
export { applyScleraShade, resolveScleraShadeOptions } from "./eye-shader/eye-sclera-shade.js";
export type { DiscUpload } from "./eye-shader/iris-disc-roughness-map.js";
export { buildIrisDiscRoughnessMap, IRIS_RADIUS_UV, LIMBUS_WIDTH_UV, ROUGH_DISC_INNER, readDiscUpload } from "./eye-shader/iris-disc-roughness-map.js";
