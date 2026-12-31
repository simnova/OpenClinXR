/**
 * Test support: the stub physics adapter and its metadata factory.
 *
 * The stub is a test double for the contract layer (fixed-step, input log,
 * snapshot hash and replay arithmetic) — no page or command uses it, so it
 * lives with the tests instead of being published from the package.
 * Real-engine behaviour is covered by real-engine-loaded.test.ts.
 */

import type {
  PhysicsAdapter,
  PhysicsStateSnapshot,
  PhysicsTickInput,
} from "@openclinxr/physics-touch-contract";
import { defaultNotEvidenceFor } from "@openclinxr/physics-touch-contract";

/**
 * Factory for stub metadata (shape checked structurally against the
 * adapter meta the contract tests assert on).
 */
export function createStubPhysicsArtifactMeta() {
  return {
    determinismScope: "local" as const,
    notEvidenceFor: defaultNotEvidenceFor(),
    generatorVersion: "0.1.0",
    engineId: "stub",
    seed: 42,
    fixedDt: 1 / 60,
  };
}

/**
 * Stub adapter for testing the contract layer.
 * Maintains a simple in-memory state for determinism verification.
 */
export class StubPhysicsAdapter implements PhysicsAdapter {
  readonly meta: ReturnType<typeof createStubPhysicsArtifactMeta>;

  private _seed: number;
  private _tick: number;
  private _state: Record<string, number>;

  constructor(seed = 42) {
    this._seed = seed;
    this._tick = 0;
    this._state = {};
    this.meta = {
      determinismScope: "local",
      notEvidenceFor: [
        "clinical_validity",
        "exam_equivalence",
        "scoring",
        "learner_readiness",
      ],
      generatorVersion: "0.1.0",
      engineId: "stub",
      seed,
      fixedDt: 1 / 60,
    };
  }

  step(input: PhysicsTickInput): void {
    this._tick = input.tick;
    // Simple deterministic state mutation: accumulate joint positions
    for (const pose of input.jointPoses) {
      const key = `pose_${pose.jointId}`;
      this._state[key] = (this._state[key] ?? 0) + pose.position.x;
    }
    this._state["tick"] = this._tick;
    this._state["seed"] = this._seed;
  }

  takeSnapshotBytes(): Uint8Array {
    const json = JSON.stringify(this._state, Object.keys(this._state).sort((a, b) => Number(a > b) - Number(a < b)));
    return new TextEncoder().encode(json);
  }

  takeSnapshot(): PhysicsStateSnapshot {
    return this.takeSnapshotBytes();
  }

  applySnapshot(snapshot: PhysicsStateSnapshot): void {
    const json = new TextDecoder().decode(snapshot);
    this._state = JSON.parse(json) as Record<string, number>;
    this._tick = this._state["tick"] ?? 0;
    this._seed = this._state["seed"] ?? this._seed;
  }

  reset(seed: number): void {
    this._seed = seed;
    this._tick = 0;
    this._state = {};
  }
}
