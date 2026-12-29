/**
 * Public interface of @ui-recipe-view-lib/graph-layout.
 *
 * Named lists, not `export *`. Extracted from `@openclinxr/ui-recipe-view`
 * (SP5B, 2026-12-28): the measured layout, node fitting and preserved-flow
 * capture/restore moved here; `@openclinxr/ui-recipe-view` consumes these
 * names in production. This package is strict under the recursive
 * public-interface rules (absent from the existing-packages manifest in
 * architecture-rules, so automatically new) — every name below must keep a
 * non-test consumer outside this package, and tests import this package only
 * through this public entry. Internal layout helpers (depth, grouping,
 * estimated sizes and column stacking) stay in their implementation modules
 * unpublished; stacking is exercised through `layoutMeasured`.
 */
export {
  FALLBACK_NODE_HEIGHT,
  FALLBACK_NODE_WIDTH,
  layoutGraph,
  layoutMeasured,
  type MeasuredSize,
} from "./recipe-graph-layout.js";
export { fitRecipeNode } from "./recipe-graph-navigation.js";
export {
  capturePreservedFlowState,
  type PreservedFlowState,
  restorePreservedViewport,
} from "./recipe-graph-preserved-flow.js";
