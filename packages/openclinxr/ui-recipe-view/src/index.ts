/**
 * Public interface of @openclinxr/ui-recipe-view.
 *
 * Named lists, not `export *`. Extracted from `@openclinxr/ui-route-admin`
 * (SP5, 2026-12-28): the recipe graph, scenario picker and checklist routes
 * moved here; apps/ui-admin consumes these three route components in
 * production through lazy imports. This package is strict under the
 * recursive public-interface rules (absent from the existing-packages
 * manifest in architecture-rules, so automatically new) — every name below
 * must keep a non-test consumer outside this package, and tests import this
 * package only through this public entry. Node, viewer and room-panel
 * helpers stay in their implementation modules unpublished; layout,
 * navigation and preserved-flow helpers live in
 * `@ui-recipe-view-lib/graph-layout` (SP5B).
 */
export {
  RecipeChecklistRoute,
  RecipeGraphRoute,
  RecipeScenarioPickerRoute,
} from "./recipe-graph-entry.js";
