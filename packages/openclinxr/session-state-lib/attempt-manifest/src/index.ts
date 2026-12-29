/**
 * Public interface of @session-state-lib/attempt-manifest, a part of
 * @openclinxr/session-state.
 *
 * Named lists, not `export *`. Restored from the deleted
 * `session-state/src/attempt-manifest` module (MVP1): the sealed
 * replayable attempt-manifest types, the immutable-seal validator and the
 * ordered-segment replay. The assembled-exam REST routes are the production
 * consumer: they seal the record from a run's admitted phase events and
 * return its replay order. This package is strict under the recursive
 * public-interface rules.
 */
export { createImmutableAttemptManifest } from "./durable-attempt-manifest.js";
export {
  reconstructOrderedAttemptSegmentsFromManifest,
  type ReconstructedAttemptSegment,
} from "./replay-from-manifest.js";
export {
  ATTEMPT_MANIFEST_STATION_PHASE_TYPES,
  attemptManifestClaimBoundary,
  attemptManifestNotEvidenceFor,
  type ReplayableAttemptManifest,
} from "./types.js";
