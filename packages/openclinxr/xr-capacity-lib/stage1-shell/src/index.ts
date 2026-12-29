/** Public interface of @xr-capacity-lib/stage1-shell, a part of @openclinxr/xr-capacity. */
export { attachBoundaries } from "./stage1/shell/boundary.js";
export type { BoundaryObservation } from "./stage1/shell/boundary.js";
export { createStage1 } from "./stage1/shell/controller.js";
export type { Stage1Metadata } from "./stage1/shell/types.js";
export { createXrLifecycle } from "./stage1/shell/xr.js";
