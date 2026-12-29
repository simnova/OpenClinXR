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
 *
 * Every name published here is consumed by non-test code: the arena page
 * and command in apps/arena/physics-clinical-touch, or the factory tools.
 */

// Fixed step (C1)
export {
  FIXED_DT,
  accumulateFrameTime,
  consumeTick,
  createFixedStepAccumulator,
} from "./fixed-step.js";

// Input log (C2)
export {
  appendTickInput,
  createInputLog,
  getTickInput,
  inputLogLength,
  listTickInputs,
} from "./input-log.js";
export type {
  InputLog,
  PhysicsArtifactMeta,
  PhysicsTickInput,
  SnapshotChecksum,
} from "./types.js";
export { defaultNotEvidenceFor } from "./types.js";

// Snapshot hash (C3)
export { hashState } from "./snapshot-hash.js";

// Replay (C6)
export {
  DEFAULT_CHECKPOINT_INTERVAL,
  replayFromSnapshot,
  replayInputLog,
} from "./replay.js";

// Adapter contract
export type {
  PhysicsAdapter,
  PhysicsStateSnapshot,
} from "./adapters/physics-adapter.js";
export {
  RapierRealAdapter,
  initRapier,
  isRapierInitialized,
  rapierEngineVersion,
} from "./adapters/rapier-real.js";

// Promotion gates (MADR 0030/0031)
export {
  PHYSICS_TOUCH_PROMOTION,
  bakedTransformsCaptureAllowed,
  liveEngineProductionAllowed,
  runtimePromotionAllowed,
} from "./promotion-gates.js";

// Palpation scenario
export {
  DEFAULT_PALPATION_SITES,
  buildPalpationInputLog,
} from "./scenarios/palpation.js";
export type { PalpationConfig } from "./scenarios/palpation.js";

// Cagematch metrics
export { runMeasuredMetrics } from "./metrics/measure.js";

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
