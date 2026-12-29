/**
 * C6 — Replay.
 *
 * Replay an input log; checkpoint every N ticks.
 * Supports snapshot restore at tick k for equivalence verification.
 */

import type { InputLog, SnapshotChecksum } from "./types.js";
import { hashState } from "./snapshot-hash.js";
import type { PhysicsAdapter, PhysicsStateSnapshot } from "./adapters/physics-adapter.js";

/** Default checkpoint interval: every 30 ticks (C3). */
export const DEFAULT_CHECKPOINT_INTERVAL = 30;

/**
 * Replay result: the list of snapshot checksums at each checkpoint tick.
 */
export type ReplayResult = {
  checksums: SnapshotChecksum[];
};

/**
 * The full replay state including the adapter's accumulated snapshots
 * (so we can restore at a specific tick for C6 equivalence tests).
 */
export type ReplayTrace = {
  result: ReplayResult;
  /** Snapshots taken at each checkpoint, keyed by tick. */
  snapshots: Map<number, PhysicsStateSnapshot>;
};

/** Base64-encode snapshot bytes (browser- and Node-safe; no Buffer). */
function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

/**
 * Replay an input log against a physics adapter.
 * Takes a snapshot every `checkpointInterval` ticks.
 * Returns the checksums and snapshots for later restore testing.
 *
 * The adapter handles engine-specific step, snapshot, applySnapshot, reset.
 */
export function replayInputLog(
  adapter: PhysicsAdapter,
  log: InputLog,
  checkpointInterval: number = DEFAULT_CHECKPOINT_INTERVAL,
): ReplayTrace {
  const checksums: SnapshotChecksum[] = [];
  const snapshots = new Map<number, PhysicsStateSnapshot>();

  for (const input of log.entries) {
    adapter.step(input);

    if (input.tick % checkpointInterval === 0) {
      const snapshotBytes = adapter.takeSnapshotBytes();
      const sha256 = hashState(bytesToBase64(snapshotBytes));
      checksums.push({ tick: input.tick, sha256 });
      snapshots.set(input.tick, adapter.takeSnapshot());
    }
  }

  return {
    result: { checksums },
    snapshots,
  };
}

/**
 * Replay from a restored snapshot at tick k, then continue replaying
 * the remaining input log entries (tick > k).
 * Used to verify C6: after snapshot restore at tick k → same checksums thereafter.
 */
export function replayFromSnapshot(
  adapter: PhysicsAdapter,
  restoredSnapshot: PhysicsStateSnapshot,
  log: InputLog,
  startTick: number,
  checkpointInterval: number = DEFAULT_CHECKPOINT_INTERVAL,
): ReplayResult {
  adapter.applySnapshot(restoredSnapshot);

  const checksums: SnapshotChecksum[] = [];

  for (const input of log.entries) {
    if (input.tick <= startTick) continue;

    adapter.step(input);

    if (input.tick % checkpointInterval === 0) {
      const snapshotBytes = adapter.takeSnapshotBytes();
      const sha256 = hashState(bytesToBase64(snapshotBytes));
      checksums.push({ tick: input.tick, sha256 });
    }
  }

  return { checksums };
}
