/**
 * Public interface of @room-building-lib/stage-cache.
 *
 * Named lists, not `export *`. Extracted from `@openclinxr/room-building`
 * (SP4B): the room-chain stage cache (per-stage content keys, complete-
 * entry store/lookup/restore). The sole outside consumer is room-building's
 * room chain, which keys each stage, serves hits, and stores results
 * through these names.
 */
export type { CollectStageKeyResult, RoomChainCacheStage } from "./room_chain/cache.js";
export {
  collectStageKeyInputs,
  lookupStageCache,
  readCachedResult,
  restoreStageCache,
  scrubLightingKeyInput,
  storeStageCache,
} from "./room_chain/cache.js";
