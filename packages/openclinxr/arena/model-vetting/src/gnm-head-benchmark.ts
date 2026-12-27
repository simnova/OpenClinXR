/**
 * GNM Head V4 mesh/runtime benchmark: measured baselines + pure budget evaluator.
 *
 * MEASURED FACTS (2026-12-27, pygltflib 1.16.5 + trimesh 5.2.6; see
 * samples/benchmark_measurements.json for the reproducible script, full paths and sha256):
 *   gnm_head_{neutral,happy,surprise}.glb  17821 verts, 35324 tris, 1 primitive, 0 morphs
 *     (expression is baked per-sample; the GLB carries no skin/joints), 638508 raw bytes.
 *   mpfb-gown-adult-patient.glb            29121 verts, 40277 tris, 17 primitives, 47 morphs
 *   mpfb-clinical-nurse-adult.glb          46999 verts, 38958 tris, 17 primitives, 47 morphs
 *   mpfb-viseme-inspect.glb                46327 verts, 69067 tris, 17 primitives, 47 morphs
 * MPFB morphs live on 8 body primitives only: max 47 per primitive, 376 summed across
 * primitives, 47 distinct target names. Morph-affected vertices are the body-primitive
 * vertices (9791 / 8437 / 7006), NOT the file vertex total.
 *
 * ESTIMATES (not device measurements): Quest3/WebXR and CloudXR budgets below are
 * configurable thresholds plus a linear morph-eval model scaled from the given offline
 * numpy baseline (6.449 ms for 383 dims over 17821 verts). The per-profile device factor
 * is an assumption (Quest 2.0x, CloudXR 0.25x GPU-assisted), never a Quest measurement.
 *
 * Scope: GNM Head complements Anny phenotype truth + MPFB2 body work; Body is excluded.
 * notEvidenceFor: physical Quest 3 readiness, CloudXR stream quality, clinical validity,
 * facial-expression fidelity, or production frame rates.
 */

export const OPENXR_FACIAL_EXPRESSION_COUNT = 52;

export interface GnmHeadV4Reference {
  readonly vertexCount: number;
  readonly triangleCount: number;
  readonly identityDimension: number;
  readonly expressionDimension: number;
  readonly jointCount: number;
  readonly jointNames: readonly string[];
  readonly numpyEval50AvgMs: number;
  readonly loadSeconds: number;
  readonly hasUv: boolean;
  readonly rotationFrame: string;
  readonly scope: string;
  readonly complements: readonly string[];
  readonly excludes: string;
}

export const GNM_HEAD_V4_REFERENCE: GnmHeadV4Reference = Object.freeze({
  vertexCount: 17821,
  triangleCount: 35324,
  identityDimension: 253,
  expressionDimension: 383,
  jointCount: 4,
  jointNames: Object.freeze(["neck", "head", "left_eye", "right_eye"]),
  numpyEval50AvgMs: 6.449,
  loadSeconds: 1.254,
  hasUv: false,
  rotationFrame: "world_aligned",
  scope: "GNM Head V4 head only",
  complements: Object.freeze(["Anny phenotype truth", "MPFB2 body"]),
  excludes: "body",
});

export interface MeasuredMeshBaseline {
  readonly id: string;
  readonly fileName: string;
  readonly source: "gnm-head-v4-sample" | "shipped-mpfb";
  readonly vertexCount: number;
  readonly triangleCount: number;
  readonly primitiveCount: number;
  readonly meshCount: number;
  /** Distinct morph targets on a morph-carrying primitive (max per primitive). GNM GLBs bake expression: 0. */
  readonly morphTargetCount: number;
  /** Sum of per-primitive morph counts (47 x 8 body primitives = 376 on MPFB; not a distinct count). */
  readonly morphTargetCountSummedAcrossPrimitives: number;
  /** Vertices on morph-carrying primitives. GNM PCA eval would affect all 17821; MPFB body only. */
  readonly morphAffectedVertexCount: number;
  /** Joints in the GLB. GNM model joints (4) are not skinned into the sample GLBs: 0. */
  readonly jointCountInGlb: number;
  readonly rawBytes: number;
  /** gzip level 9, mtime 0. */
  readonly gzipBytes: number;
  readonly sha256: string;
  readonly manifestEvalMs?: number;
}

function baseline(b: MeasuredMeshBaseline): MeasuredMeshBaseline {
  return Object.freeze(b);
}

export const GNM_HEAD_MEASURED_SAMPLES: readonly MeasuredMeshBaseline[] = Object.freeze([
  baseline({
    id: "gnm-head-neutral",
    fileName: "gnm_head_neutral.glb",
    source: "gnm-head-v4-sample",
    vertexCount: 17821,
    triangleCount: 35324,
    primitiveCount: 1,
    meshCount: 1,
    morphTargetCount: 0,
    morphTargetCountSummedAcrossPrimitives: 0,
    morphAffectedVertexCount: 17821,
    jointCountInGlb: 0,
    rawBytes: 638508,
    gzipBytes: 366286,
    sha256: "c60e6f91e6238257be1e0d5d53214a5a512523efdde5be9e787e5832b66da6ab",
    manifestEvalMs: 9.446,
  }),
  baseline({
    id: "gnm-head-happy",
    fileName: "gnm_head_happy.glb",
    source: "gnm-head-v4-sample",
    vertexCount: 17821,
    triangleCount: 35324,
    primitiveCount: 1,
    meshCount: 1,
    morphTargetCount: 0,
    morphTargetCountSummedAcrossPrimitives: 0,
    morphAffectedVertexCount: 17821,
    jointCountInGlb: 0,
    rawBytes: 638508,
    gzipBytes: 366299,
    sha256: "d8dc4a8861cc2531c0da9a92cc7c12e8f1879b7f7fb64e2cde95d6e677afc465",
    manifestEvalMs: 6.787,
  }),
  baseline({
    id: "gnm-head-surprise",
    fileName: "gnm_head_surprise.glb",
    source: "gnm-head-v4-sample",
    vertexCount: 17821,
    triangleCount: 35324,
    primitiveCount: 1,
    meshCount: 1,
    morphTargetCount: 0,
    morphTargetCountSummedAcrossPrimitives: 0,
    morphAffectedVertexCount: 17821,
    jointCountInGlb: 0,
    rawBytes: 638508,
    gzipBytes: 366437,
    sha256: "db3c548959ddbb6c47f26906b844ac18637b571307ceefcf71702b11c87ec7df",
    manifestEvalMs: 6.941,
  }),
]);

export const SHIPPED_MPFB_MEASURED_SAMPLES: readonly MeasuredMeshBaseline[] = Object.freeze([
  baseline({
    id: "mpfb-gown-adult-patient",
    fileName: "mpfb-gown-adult-patient.glb",
    source: "shipped-mpfb",
    vertexCount: 29121,
    triangleCount: 40277,
    primitiveCount: 17,
    meshCount: 10,
    morphTargetCount: 47,
    morphTargetCountSummedAcrossPrimitives: 376,
    morphAffectedVertexCount: 9791,
    jointCountInGlb: 138,
    rawBytes: 20660044,
    gzipBytes: 13040913,
    sha256: "5f18b35eda0ad37d2c3994526c10d50fb3e5c3a7e9e20097a3730b239e2b81f0",
  }),
  baseline({
    id: "mpfb-clinical-nurse-adult",
    fileName: "mpfb-clinical-nurse-adult.glb",
    source: "shipped-mpfb",
    vertexCount: 46999,
    triangleCount: 38958,
    primitiveCount: 17,
    meshCount: 10,
    morphTargetCount: 47,
    morphTargetCountSummedAcrossPrimitives: 376,
    morphAffectedVertexCount: 8437,
    jointCountInGlb: 137,
    rawBytes: 8775848,
    gzipBytes: 5436236,
    sha256: "3241acc683c3c17cadabe13e2437f46fb77df641fb8764e2c4a27d1ebb2657fb",
  }),
  baseline({
    id: "mpfb-viseme-inspect",
    fileName: "mpfb-viseme-inspect.glb",
    source: "shipped-mpfb",
    vertexCount: 46327,
    triangleCount: 69067,
    primitiveCount: 17,
    meshCount: 10,
    morphTargetCount: 47,
    morphTargetCountSummedAcrossPrimitives: 376,
    morphAffectedVertexCount: 7006,
    jointCountInGlb: 137,
    rawBytes: 13933096,
    gzipBytes: 11152667,
    sha256: "9d56a25ccf0fe3a1998a08d5880258a20eefc40f44d9c28f47f0fde4ecf35bff",
  }),
]);

export const ALL_MEASURED_MESH_BASELINES: readonly MeasuredMeshBaseline[] = Object.freeze([
  ...GNM_HEAD_MEASURED_SAMPLES,
  ...SHIPPED_MPFB_MEASURED_SAMPLES,
]);

const MIB = 1024 * 1024;

export interface MeshRuntimeBudget {
  readonly id: string;
  readonly refreshHz: number;
  readonly maxTrianglesPerActor: number;
  readonly maxVerticesPerActor: number;
  readonly maxPrimitivesPerActor: number;
  readonly maxMorphTargetsPerActor: number;
  readonly maxJointsPerActor: number;
  readonly maxRawBytesPerActor: number;
  readonly maxGzipBytesPerActor: number;
  readonly maxMorphPositionBufferBytesPerActor: number;
  readonly maxEstimatedGpuBytesPerActor: number;
  /** Position-only float32 xyz delta per morph vertex by default (3 x 4 bytes). */
  readonly morphTargetBytesPerVertex: number;
  /** Multiplier on the offline-numpy-scaled morph eval. Assumption per profile, not measured. */
  readonly morphEvaluationDeviceFactor: number;
  readonly maxMorphEvalFractionOfFrameBudget: number;
  /** Effective triangle throughput assumption (triangles/second), not a silicon peak. */
  readonly trianglesPerSecond: number;
  readonly millisecondsPerPrimitive: number;
}

/**
 * Quest 3 / WebXR profile. Thresholds are configurable budget assumptions chosen so the
 * shipped MPFB bodies and a 52-morph GNM head fit, while a 383-morph PCA head does not:
 * 52 morphs = 11,120,304 position bytes and ~1.75 ms modelled eval at 90 Hz;
 * 383 morphs = 81,905,316 bytes and ~12.90 ms modelled eval (over an 11.11 ms frame).
 */
export const QUEST3_WEBXR_RUNTIME_BUDGET: MeshRuntimeBudget = Object.freeze({
  id: "quest3-webxr",
  refreshHz: 90,
  maxTrianglesPerActor: 500000,
  maxVerticesPerActor: 500000,
  maxPrimitivesPerActor: 64,
  maxMorphTargetsPerActor: 64,
  maxJointsPerActor: 256,
  maxRawBytesPerActor: 32 * MIB,
  maxGzipBytesPerActor: 24 * MIB,
  maxMorphPositionBufferBytesPerActor: 16 * MIB,
  maxEstimatedGpuBytesPerActor: 64 * MIB,
  morphTargetBytesPerVertex: 12,
  morphEvaluationDeviceFactor: 2.0,
  maxMorphEvalFractionOfFrameBudget: 0.25,
  trianglesPerSecond: 100000000,
  millisecondsPerPrimitive: 0.02,
});

/**
 * CloudXR profile: rendering moves to a server GPU, so triangle/primitive/morph-buffer
 * ceilings rise and morph blend is modelled as GPU-assisted (0.25x the offline baseline).
 * Streaming encode/decode latency is outside this model and is not evidenced here.
 */
export const CLOUDXR_RUNTIME_BUDGET: MeshRuntimeBudget = Object.freeze({
  id: "cloudxr",
  refreshHz: 90,
  maxTrianglesPerActor: 2000000,
  maxVerticesPerActor: 2000000,
  maxPrimitivesPerActor: 256,
  maxMorphTargetsPerActor: 512,
  maxJointsPerActor: 512,
  maxRawBytesPerActor: 128 * MIB,
  maxGzipBytesPerActor: 96 * MIB,
  maxMorphPositionBufferBytesPerActor: 128 * MIB,
  maxEstimatedGpuBytesPerActor: 256 * MIB,
  morphTargetBytesPerVertex: 12,
  morphEvaluationDeviceFactor: 0.25,
  maxMorphEvalFractionOfFrameBudget: 0.25,
  trianglesPerSecond: 1000000000,
  millisecondsPerPrimitive: 0.005,
});

export interface MeshRuntimeInput {
  readonly id: string;
  readonly vertexCount: number;
  readonly triangleCount: number;
  readonly primitiveCount: number;
  /** Distinct morphs actually evaluated per frame (52 OpenXR, 383 GNM PCA, 47 MPFB, 0 baked). */
  readonly morphTargetCount: number;
  readonly jointCount?: number;
  readonly rawBytes: number;
  readonly gzipBytes: number;
  /** Defaults to vertexCount. Set lower when only a body subset carries morphs (MPFB). */
  readonly morphAffectedVertexCount?: number;
}

export interface EvaluateMeshRuntimeOptions {
  readonly actorCount?: number;
  readonly refreshHz?: number;
  readonly shareMorphPositionBuffersAcrossActors?: boolean;
  readonly morphEvaluationDeviceFactor?: number;
}

export interface MeshRuntimeBudgetCheck {
  readonly id: string;
  readonly passed: boolean;
  readonly actual: number;
  readonly limit: number;
  readonly unit: string;
  readonly detail: string;
}

export interface MeshRuntimeEvaluation {
  readonly meshId: string;
  readonly budgetId: string;
  readonly verdict: "pass" | "fail";
  readonly withinBudget: boolean;
  readonly actorCount: number;
  readonly refreshHz: number;
  readonly frameBudgetMs: number;
  readonly morphTargetCount: number;
  readonly morphAffectedVertexCount: number;
  readonly morphPositionBufferBytesPerActor: number;
  readonly morphPositionBufferBytesTotal: number;
  readonly basePositionBytesPerActor: number;
  readonly indexBytesPerActor: number;
  readonly estimatedGpuBytesPerActor: number;
  readonly estimatedGpuBytesTotal: number;
  readonly estimatedMorphEvalMsPerFrame: number;
  readonly morphEvalFractionOfFrameBudget: number;
  readonly estimatedTriangleThroughputMsPerFrame: number;
  readonly estimatedPrimitiveOverheadMsPerFrame: number;
  readonly estimatedFrameMsPerFrame: number;
  readonly checks: readonly MeshRuntimeBudgetCheck[];
  readonly claimScope: string;
  readonly notEvidenceFor: string;
}

function requireNonEmptyString(value: unknown, name: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TypeError(`${name} must be a non-empty string`);
  }
  return value;
}

function requireSafeInteger(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new TypeError(`${name} must be a safe integer, got ${String(value)}`);
  }
  return value;
}

function requireNonNegativeSafeInteger(value: unknown, name: string): number {
  const n = requireSafeInteger(value, name);
  if (n < 0) throw new RangeError(`${name} must be >= 0, got ${n}`);
  return n;
}

function requirePositiveSafeInteger(value: unknown, name: string): number {
  const n = requireSafeInteger(value, name);
  if (n < 1) throw new RangeError(`${name} must be >= 1, got ${n}`);
  return n;
}

function requireFinitePositive(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be a finite number > 0, got ${String(value)}`);
  }
  return value;
}

function requireFiniteNonNegative(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be a finite number >= 0, got ${String(value)}`);
  }
  return value;
}

function validateBudget(budget: MeshRuntimeBudget): void {
  if (typeof budget !== "object" || budget === null) {
    throw new TypeError("budget must be an object");
  }
  requireNonEmptyString(budget.id, "budget.id");
  requireFinitePositive(budget.refreshHz, "budget.refreshHz");
  if (budget.refreshHz > 1000) throw new RangeError(`budget.refreshHz must be <= 1000, got ${budget.refreshHz}`);
  for (const key of [
    "maxTrianglesPerActor",
    "maxVerticesPerActor",
    "maxPrimitivesPerActor",
    "maxMorphTargetsPerActor",
    "maxJointsPerActor",
    "maxRawBytesPerActor",
    "maxGzipBytesPerActor",
    "maxMorphPositionBufferBytesPerActor",
    "maxEstimatedGpuBytesPerActor",
    "morphTargetBytesPerVertex",
  ] as const) {
    requirePositiveSafeInteger(budget[key], `budget.${key}`);
  }
  requireFinitePositive(budget.morphEvaluationDeviceFactor, "budget.morphEvaluationDeviceFactor");
  requireFinitePositive(budget.trianglesPerSecond, "budget.trianglesPerSecond");
  requireFiniteNonNegative(budget.millisecondsPerPrimitive, "budget.millisecondsPerPrimitive");
  const fraction = budget.maxMorphEvalFractionOfFrameBudget;
  if (typeof fraction !== "number" || !Number.isFinite(fraction) || fraction <= 0 || fraction > 1) {
    throw new RangeError(
      `budget.maxMorphEvalFractionOfFrameBudget must be in (0, 1], got ${String(fraction)}`,
    );
  }
}

interface NormalizedInput {
  id: string;
  vertexCount: number;
  triangleCount: number;
  primitiveCount: number;
  morphTargetCount: number;
  jointCount: number;
  rawBytes: number;
  gzipBytes: number;
  morphAffectedVertexCount: number;
}

function normalizeInput(input: MeshRuntimeInput): NormalizedInput {
  if (typeof input !== "object" || input === null) throw new TypeError("input must be an object");
  const id = requireNonEmptyString(input.id, "input.id");
  const vertexCount = requirePositiveSafeInteger(input.vertexCount, "input.vertexCount");
  const triangleCount = requireNonNegativeSafeInteger(input.triangleCount, "input.triangleCount");
  const primitiveCount = requirePositiveSafeInteger(input.primitiveCount, "input.primitiveCount");
  const morphTargetCount = requireNonNegativeSafeInteger(input.morphTargetCount, "input.morphTargetCount");
  const jointCount =
    input.jointCount === undefined ? 0 : requireNonNegativeSafeInteger(input.jointCount, "input.jointCount");
  const rawBytes = requireNonNegativeSafeInteger(input.rawBytes, "input.rawBytes");
  const gzipBytes = requireNonNegativeSafeInteger(input.gzipBytes, "input.gzipBytes");
  const morphAffectedVertexCount =
    input.morphAffectedVertexCount === undefined
      ? vertexCount
      : requireNonNegativeSafeInteger(input.morphAffectedVertexCount, "input.morphAffectedVertexCount");
  if (morphAffectedVertexCount > vertexCount) {
    throw new RangeError(
      `input.morphAffectedVertexCount (${morphAffectedVertexCount}) must be <= input.vertexCount (${vertexCount})`,
    );
  }
  if (morphTargetCount > 0 && morphAffectedVertexCount < 1) {
    throw new RangeError("input.morphAffectedVertexCount must be >= 1 when morphTargetCount > 0");
  }
  return {
    id,
    vertexCount,
    triangleCount,
    primitiveCount,
    morphTargetCount,
    jointCount,
    rawBytes,
    gzipBytes,
    morphAffectedVertexCount,
  };
}

/** Position-delta bytes for `morphTargetCount` morphs over the affected vertices. */
export function estimateMorphPositionBufferBytes(args: {
  morphAffectedVertexCount: number;
  morphTargetCount: number;
  bytesPerVertex?: number;
}): number {
  if (typeof args !== "object" || args === null) throw new TypeError("args must be an object");
  const affected = requireNonNegativeSafeInteger(
    args.morphAffectedVertexCount,
    "args.morphAffectedVertexCount",
  );
  const morphs = requireNonNegativeSafeInteger(args.morphTargetCount, "args.morphTargetCount");
  const bytesPerVertex =
    args.bytesPerVertex === undefined
      ? 12
      : requirePositiveSafeInteger(args.bytesPerVertex, "args.bytesPerVertex");
  if (morphs > 0 && affected < 1) {
    throw new RangeError("args.morphAffectedVertexCount must be >= 1 when morphTargetCount > 0");
  }
  return affected * morphs * bytesPerVertex;
}

/**
 * Linear morph-eval estimate scaled from the given offline numpy baseline
 * (6.449 ms at 383 dims x 17821 verts). `deviceFactor` 1.0 means "same speed as
 * that baseline machine"; it is never a Quest/CloudXR measurement.
 */
export function estimateMorphEvaluationMs(args: {
  morphAffectedVertexCount: number;
  morphTargetCount: number;
  actorCount?: number;
  deviceFactor?: number;
}): number {
  if (typeof args !== "object" || args === null) throw new TypeError("args must be an object");
  const affected = requireNonNegativeSafeInteger(
    args.morphAffectedVertexCount,
    "args.morphAffectedVertexCount",
  );
  const morphs = requireNonNegativeSafeInteger(args.morphTargetCount, "args.morphTargetCount");
  if (morphs > 0 && affected < 1) {
    throw new RangeError("args.morphAffectedVertexCount must be >= 1 when morphTargetCount > 0");
  }
  const actorCount =
    args.actorCount === undefined ? 1 : requirePositiveSafeInteger(args.actorCount, "args.actorCount");
  const deviceFactor =
    args.deviceFactor === undefined ? 1 : requireFinitePositive(args.deviceFactor, "args.deviceFactor");
  if (morphs === 0 || affected === 0) return 0;
  const baselineWork = GNM_HEAD_V4_REFERENCE.vertexCount * GNM_HEAD_V4_REFERENCE.expressionDimension;
  return (GNM_HEAD_V4_REFERENCE.numpyEval50AvgMs * ((affected * morphs) / baselineWork)) * deviceFactor * actorCount;
}

function check(id: string, actual: number, limit: number, unit: string, label: string): MeshRuntimeBudgetCheck {
  const passed = actual <= limit;
  return Object.freeze({
    id,
    passed,
    actual,
    limit,
    unit,
    detail: `${label}: ${actual} ${unit} ${passed ? "<=" : ">"} ${limit} ${unit}`,
  });
}

/**
 * Pure evaluator: measured mesh facts in, budget verdict out. No device, GL, or
 * network access; every threshold comes from the caller-supplied budget profile.
 */
export function evaluateMeshAgainstRuntimeBudget(
  input: MeshRuntimeInput,
  budget: MeshRuntimeBudget,
  options?: EvaluateMeshRuntimeOptions,
): MeshRuntimeEvaluation {
  const mesh = normalizeInput(input);
  validateBudget(budget);
  const opts = options ?? {};
  if (typeof opts !== "object" || opts === null) throw new TypeError("options must be an object");
  const actorCount =
    opts.actorCount === undefined ? 1 : requirePositiveSafeInteger(opts.actorCount, "options.actorCount");
  const refreshHz = opts.refreshHz === undefined ? budget.refreshHz : requireFinitePositive(opts.refreshHz, "options.refreshHz");
  if (refreshHz > 1000) throw new RangeError(`options.refreshHz must be <= 1000, got ${refreshHz}`);
  const deviceFactor =
    opts.morphEvaluationDeviceFactor === undefined
      ? budget.morphEvaluationDeviceFactor
      : requireFinitePositive(opts.morphEvaluationDeviceFactor, "options.morphEvaluationDeviceFactor");
  const shareMorph = opts.shareMorphPositionBuffersAcrossActors ?? false;
  if (typeof shareMorph !== "boolean") {
    throw new TypeError("options.shareMorphPositionBuffersAcrossActors must be a boolean");
  }

  const frameBudgetMs = 1000 / refreshHz;
  const morphPositionBufferBytesPerActor = estimateMorphPositionBufferBytes({
    morphAffectedVertexCount: mesh.morphAffectedVertexCount,
    morphTargetCount: mesh.morphTargetCount,
    bytesPerVertex: budget.morphTargetBytesPerVertex,
  });
  const basePositionBytesPerActor = mesh.vertexCount * 12;
  const indexBytes = mesh.vertexCount > 65535 ? 4 : 2;
  const indexBytesPerActor = mesh.triangleCount * 3 * indexBytes;
  const estimatedGpuBytesPerActor =
    basePositionBytesPerActor + indexBytesPerActor + morphPositionBufferBytesPerActor;
  const morphPositionBufferBytesTotal = shareMorph
    ? morphPositionBufferBytesPerActor
    : morphPositionBufferBytesPerActor * actorCount;
  const estimatedGpuBytesTotal =
    actorCount * (basePositionBytesPerActor + indexBytesPerActor) + morphPositionBufferBytesTotal;
  const estimatedMorphEvalMsPerFrame = estimateMorphEvaluationMs({
    morphAffectedVertexCount: mesh.morphAffectedVertexCount,
    morphTargetCount: mesh.morphTargetCount,
    actorCount,
    deviceFactor,
  });
  const morphEvalFractionOfFrameBudget = estimatedMorphEvalMsPerFrame / frameBudgetMs;
  const estimatedTriangleThroughputMsPerFrame =
    (mesh.triangleCount * actorCount * 1000) / budget.trianglesPerSecond;
  const estimatedPrimitiveOverheadMsPerFrame =
    mesh.primitiveCount * actorCount * budget.millisecondsPerPrimitive;
  const estimatedFrameMsPerFrame =
    estimatedMorphEvalMsPerFrame +
    estimatedTriangleThroughputMsPerFrame +
    estimatedPrimitiveOverheadMsPerFrame;

  const checks: MeshRuntimeBudgetCheck[] = [
    check("triangles-per-actor", mesh.triangleCount, budget.maxTrianglesPerActor, "triangles", "triangles per actor"),
    check("vertices-per-actor", mesh.vertexCount, budget.maxVerticesPerActor, "vertices", "vertices per actor"),
    check("primitives-per-actor", mesh.primitiveCount, budget.maxPrimitivesPerActor, "primitives", "primitives per actor"),
    check("morph-targets-per-actor", mesh.morphTargetCount, budget.maxMorphTargetsPerActor, "morphs", "morph targets per actor"),
    check("joints-per-actor", mesh.jointCount, budget.maxJointsPerActor, "joints", "joints per actor"),
    check("raw-bytes-per-actor", mesh.rawBytes, budget.maxRawBytesPerActor, "bytes", "raw bytes per actor"),
    check("gzip-bytes-per-actor", mesh.gzipBytes, budget.maxGzipBytesPerActor, "bytes", "gzip bytes per actor"),
    check(
      "morph-position-buffer-per-actor",
      morphPositionBufferBytesPerActor,
      budget.maxMorphPositionBufferBytesPerActor,
      "bytes",
      "morph position buffer per actor",
    ),
    check(
      "estimated-gpu-per-actor",
      estimatedGpuBytesPerActor,
      budget.maxEstimatedGpuBytesPerActor,
      "bytes",
      "estimated GPU bytes per actor (base position + index + morph positions)",
    ),
    check(
      "morph-eval-frame-fraction",
      morphEvalFractionOfFrameBudget,
      budget.maxMorphEvalFractionOfFrameBudget,
      "fraction",
      "morph eval fraction of frame budget",
    ),
    check("estimated-frame", estimatedFrameMsPerFrame, frameBudgetMs, "ms", "estimated frame time"),
  ];

  const withinBudget = checks.every((c) => c.passed);
  return Object.freeze({
    meshId: mesh.id,
    budgetId: budget.id,
    verdict: withinBudget ? "pass" : "fail",
    withinBudget,
    actorCount,
    refreshHz,
    frameBudgetMs,
    morphTargetCount: mesh.morphTargetCount,
    morphAffectedVertexCount: mesh.morphAffectedVertexCount,
    morphPositionBufferBytesPerActor,
    morphPositionBufferBytesTotal,
    basePositionBytesPerActor,
    indexBytesPerActor,
    estimatedGpuBytesPerActor,
    estimatedGpuBytesTotal,
    estimatedMorphEvalMsPerFrame,
    morphEvalFractionOfFrameBudget,
    estimatedTriangleThroughputMsPerFrame,
    estimatedPrimitiveOverheadMsPerFrame,
    estimatedFrameMsPerFrame,
    checks: Object.freeze(checks),
    claimScope: "configurable budget arithmetic over measured mesh counts; thresholds are profile assumptions",
    notEvidenceFor:
      "physical Quest 3 readiness, CloudXR streaming quality, clinical validity, expression fidelity, or measured device frame rates",
  });
}
