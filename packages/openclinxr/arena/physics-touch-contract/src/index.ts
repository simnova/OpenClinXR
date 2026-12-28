/**
 * @openclinxr/physics-touch-contract
 *
 * Determinism contract for physics-compliant clinical touch.
 * One interface, three engine adapters (stub/havok/rapier/jolt).
 *
 * C1: Fixed step at dt = 1/60
 * C2: Input as recorded stream (no live device reads)
 * C3: Snapshot + SHA-256 checksum every N ticks
 * C4: No non-reproducible inputs to the solver
 * C5: Declared determinism scope
 * C6: Replay equivalence (identical input → identical checksums)
 * C7: Physics output is not scoring evidence
 */

// Fixed step (C1): currentTick unpublished (ID3) — tick state is read from
// the accumulator returned by createFixedStepAccumulator / advanced by consumeTick.
// Input log (C2)

// Replay (C6)

// Snapshot hash (C3)

export {
  defaultNotEvidenceFor,
} from "./types.js";

// Adapter contract

export {
  runMeasuredMetrics,
} from "./metrics/measure.js";

// Cagematch metrics

import "./inspection/scenario-inspection.js";

export type {
  ComplianceRegion,
  GuardingTriggerEntry,
  Habitus,
  HabitusBodyRegion,
  HabitusJoint,
  JointLimit,
} from "./factory/habitus-tables.js";
export type {
  PhenotypeBodyMechanics,
  PhysicsConfigPhenotypeInput,
  PhysicsConfigV1,
} from "./factory/physics-config-v1.js";
// Factory physics-config generation, consumed by tools factory artifact generation.
export {
  generatePhysicsConfigFromPhenotype,
} from "./factory/physics-config-v1.js";
