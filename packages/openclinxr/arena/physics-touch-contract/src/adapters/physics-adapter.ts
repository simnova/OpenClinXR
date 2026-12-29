/**
 * Adapter contract — one interface, three engines.
 *
 * No candidate-specific types escape this adapter.
 * Havok, Rapier, and Jolt adapters must implement this interface.
 */

import type {
  PhysicsArtifactMeta,
  PhysicsTickInput,
} from "../types.js";

/**
 * A serializable snapshot of the physics world state.
 * Engine-specific binary format; opaque to the contract layer.
 */
export type PhysicsStateSnapshot = Uint8Array;

/**
 * The physics adapter interface.
 * Each engine (stub, havok, rapier, jolt) provides its own implementation.
 */
export interface PhysicsAdapter {
  /** Step the physics world forward by one fixed tick with the given input. */
  step(input: PhysicsTickInput): void;

  /** Take a checksummable snapshot of the current solver state (C3). */
  takeSnapshotBytes(): Uint8Array;

  /** Take a full snapshot for later restore. */
  takeSnapshot(): PhysicsStateSnapshot;

  /** Restore the solver state from a snapshot. */
  applySnapshot(snapshot: PhysicsStateSnapshot): void;

  /** Reset the world to initial state with the given seed. */
  reset(seed: number): void;

  /** Read-only metadata for this adapter. */
  readonly meta: PhysicsArtifactMeta;
}
