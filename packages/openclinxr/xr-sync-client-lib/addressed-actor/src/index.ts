/**
 * Public interface of @xr-sync-client-lib/addressed-actor, a part of @openclinxr/xr-sync-client.
 *
 * Named lists, not `export *`. Extracted from `@openclinxr/xr-sync-client` (RI8):
 * which cast actor a learner sentence addresses (gaze cone, vocative role/name
 * terms, last speaker/addressed fallbacks) moved here; the owner's
 * encounter-turns, direct-utterance box and headset entry consume these names
 * in production. This package is strict under the recursive public-interface
 * rules (absent from the existing-packages manifest in architecture-rules, so
 * automatically new) — every name below must keep a non-test consumer outside
 * this package, and tests import this package only through this public entry.
 * `PlacedObject`, `Vec3` and `AddressedActorInput` stay in `addressed-actor.ts`
 * unpublished; tests derive them from the published functions' parameters.
 */
export type { GazeView } from "./addressed-actor.js";
export { addressTermsForRole, gazeViewOf, gazedActorId, pickAddressedActor, vocativeActorId } from "./addressed-actor.js";
