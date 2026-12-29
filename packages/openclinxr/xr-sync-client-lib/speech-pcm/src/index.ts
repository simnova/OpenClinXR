/**
 * Public interface of @xr-sync-client-lib/speech-pcm, a part of @openclinxr/xr-sync-client.
 *
 * Named lists, not `export *`. Extracted from `@openclinxr/xr-sync-client` (RI8):
 * learner-speech PCM16 resampling and RMS level moved here; the owner's
 * speech capture consumes these names in production. This package is strict
 * under the recursive public-interface rules (absent from the existing-packages
 * manifest in architecture-rules, so automatically new) — every name below
 * must keep a non-test consumer outside this package, and tests import this
 * package only through this public entry.
 */
export { downsampleToPcm16, pcmRms } from "./speech-pcm.js";
