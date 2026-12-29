/**
 * Public interface of @test-harness-lib/station-simulation, a part of @openclinxr/test-harness.
 *
 * Named lists, not `export *`. Extracted from `@openclinxr/test-harness` (RI8):
 * the ED chest-pain simulation, its mock benchmark report and the adversarial
 * probe it embeds moved here; `@openclinxr/test-harness`'s bench-mock script
 * consumes these names in production. This package is strict under the
 * recursive public-interface rules (absent from the existing-packages manifest
 * in architecture-rules, so automatically new) — every name below must keep a
 * non-test consumer outside this package, and tests import this package only
 * through this public entry. `buildAdversarialProbeReport`, `SimulationResult`
 * and the other report types stay in their implementation modules unpublished;
 * the adversarial probe is exercised through `buildMockBenchmarkReport`.
 */
export { buildMockBenchmarkReport } from "./benchmark-report.js";
export { runEdChestPainSimulation } from "./station-simulation.js";
