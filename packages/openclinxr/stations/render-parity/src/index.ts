/**
 * Render-parity station: the Python capture/comparison drivers and presets
 * ship from this package. The TypeScript capture-spec helpers are published
 * for the capture scripts that run them in production
 * (`tools/openclinxr/asset-pipeline/hair/render-parity/studio-capture.mts`
 * builds specs and spawns its dev server through them;
 * `clinic-capture.mts` spawns its dev server through `withPortlessServer`).
 */
export { loadCameras } from "./capture-args.js";
export type { CameraRec, Vec3 } from "./capture-args.js";
export { buildSpec, calibSpheres } from "./capture-spec.js";
export type { SubjectSpec } from "./capture-spec.js";
export { withPortlessServer } from "./capture-deps.js";
