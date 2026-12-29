/**
 * Public interface of @scenario-runtime-lib/station-clock, a part of @openclinxr/scenario-runtime.
 *
 * Named lists, not `export *`. Extracted from `@openclinxr/scenario-runtime` (RI16):
 * the assembled-station clock (deadline/remaining reconstruction and exactly-once
 * timeout transitions from admitted canonical events) moved here; the owner's
 * assembled-exam orchestrator consumes `observeAssembledStationClock` in production.
 * This package is strict under the recursive public-interface rules; every name
 * below keeps a non-test consumer outside this package.
 */
export type { AssembledStationClockManualCompletion, AssembledStationClockSnapshot, AssembledStationTimeoutTransition } from "./assembled-station-clock.js";
export { observeAssembledStationClock } from "./assembled-station-clock.js";
