/**
 * Class-pure headset entrypoint: the names the thin headset client (an app)
 * binds. Package consumers (server tests) keep binding ".".
 *
 * Re-exporting from index would mix "." across consumer classes, which the
 * consumer-contracts gate refuses without an allowlist reason, and the
 * allowlist is frozen. So this subpath exists instead.
 */


export { addressTermsForRole, gazeViewOf } from "@xr-sync-client-lib/addressed-actor";
export { mountDirectLearnerUtteranceBox } from "./direct-utterance.js";
export { formatSyncedTopicsLabel, isEncounterSyncSearch, writeSyncedDoorwayEyebrow } from "./encounter-sync-flags.js";
export type { EncounterSyncEvidence, UtteranceBoxDeps } from "./encounter-turns.js";
export { startEncounterSyncFromUrl } from "./encounter-turns.js";
export type { ConnectOptions } from "./options.js";

