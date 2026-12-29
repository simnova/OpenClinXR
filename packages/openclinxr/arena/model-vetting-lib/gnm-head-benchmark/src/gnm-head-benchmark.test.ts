import { describe, expect, it } from "vitest";
import {
  ALL_MEASURED_MESH_BASELINES,
  CLOUDXR_RUNTIME_BUDGET,
  evaluateMeshAgainstRuntimeBudget,
  QUEST3_WEBXR_RUNTIME_BUDGET,
  type MeasuredMeshBaseline,
  type MeshRuntimeBudget,
  type MeshRuntimeInput,
} from "@model-vetting-lib/gnm-head-benchmark";

function inputFromBaseline(b: MeasuredMeshBaseline, morphTargetCount = b.morphTargetCount): MeshRuntimeInput {
  return {
    id: b.id,
    vertexCount: b.vertexCount,
    triangleCount: b.triangleCount,
    primitiveCount: b.primitiveCount,
    morphTargetCount,
    jointCount: b.jointCountInGlb,
    rawBytes: b.rawBytes,
    gzipBytes: b.gzipBytes,
    morphAffectedVertexCount: b.morphAffectedVertexCount,
  };
}

const GNM_SAMPLES = ALL_MEASURED_MESH_BASELINES.filter((sample) => sample.source === "gnm-head-v4-sample");
const SHIPPED_SAMPLES = ALL_MEASURED_MESH_BASELINES.filter((sample) => sample.source === "shipped-mpfb");
const gnmNeutral = GNM_SAMPLES[0] as MeasuredMeshBaseline;
function gnmWithMorphs(morphTargetCount: number): MeshRuntimeInput {
  return inputFromBaseline(gnmNeutral, morphTargetCount);
}

function checkById(result: ReturnType<typeof evaluateMeshAgainstRuntimeBudget>, id: string) {
  const found = result.checks.find((c) => c.id === id);
  if (!found) throw new Error(`missing check ${id}`);
  return found;
}

describe("GNM Head V4 reference (head only; complements Anny + MPFB2, excludes Body)", () => {
  it("encodes the given reference dimensions", () => {
    for (const sample of GNM_SAMPLES) {
      expect(sample.vertexCount).toBe(17821);
      expect(sample.triangleCount).toBe(35324);
    }
    const at383 = evaluateMeshAgainstRuntimeBudget(gnmWithMorphs(383), QUEST3_WEBXR_RUNTIME_BUDGET, {
      morphEvaluationDeviceFactor: 1,
    });
    expect(at383.estimatedMorphEvalMsPerFrame).toBeCloseTo(6.449, 9);
    expect(at383.morphPositionBufferBytesPerActor).toBe(81905316);
    const at52 = evaluateMeshAgainstRuntimeBudget(gnmWithMorphs(52), QUEST3_WEBXR_RUNTIME_BUDGET);
    expect(at52.morphPositionBufferBytesPerActor).toBe(11120304);
  });
});

describe("measured GLB baselines (pygltflib/trimesh, 2026-12-27)", () => {
  it("GNM samples: 17821 verts, 35324 tris, 1 primitive, 0 baked morphs, 638508 raw bytes", () => {
    expect(GNM_SAMPLES).toHaveLength(3);
    for (const s of GNM_SAMPLES) {
      expect(s.vertexCount).toBe(17821);
      expect(s.triangleCount).toBe(35324);
      expect(s.primitiveCount).toBe(1);
      expect(s.morphTargetCount).toBe(0);
      expect(s.morphTargetCountSummedAcrossPrimitives).toBe(0);
      expect(s.jointCountInGlb).toBe(0);
      expect(s.rawBytes).toBe(638508);
      expect(Object.isFrozen(s)).toBe(true);
    }
    expect(GNM_SAMPLES.map((s) => s.fileName)).toEqual([
      "gnm_head_neutral.glb",
      "gnm_head_happy.glb",
      "gnm_head_surprise.glb",
    ]);
    expect(GNM_SAMPLES.map((s) => s.gzipBytes)).toEqual([366286, 366299, 366437]);
    expect(GNM_SAMPLES.map((s) => s.manifestEvalMs)).toEqual([9.446, 6.787, 6.941]);
  });

  it("shipped MPFB bodies: exact vert/tri/primitive/morph/raw/gzip counts", () => {
    expect(SHIPPED_SAMPLES).toHaveLength(3);
    const byId = new Map(SHIPPED_SAMPLES.map((s) => [s.id, s]));
    const gown = byId.get("mpfb-gown-adult-patient") as MeasuredMeshBaseline;
    expect([gown.vertexCount, gown.triangleCount, gown.primitiveCount]).toEqual([29121, 40277, 17]);
    expect([gown.rawBytes, gown.gzipBytes, gown.jointCountInGlb]).toEqual([20660044, 13040913, 138]);
    expect(gown.morphAffectedVertexCount).toBe(9791);

    const nurse = byId.get("mpfb-clinical-nurse-adult") as MeasuredMeshBaseline;
    expect([nurse.vertexCount, nurse.triangleCount, nurse.primitiveCount]).toEqual([46999, 38958, 17]);
    expect([nurse.rawBytes, nurse.gzipBytes, nurse.jointCountInGlb]).toEqual([8775848, 5436236, 137]);
    expect(nurse.morphAffectedVertexCount).toBe(8437);

    const viseme = byId.get("mpfb-viseme-inspect") as MeasuredMeshBaseline;
    expect([viseme.vertexCount, viseme.triangleCount, viseme.primitiveCount]).toEqual([46327, 69067, 17]);
    expect([viseme.rawBytes, viseme.gzipBytes, viseme.jointCountInGlb]).toEqual([13933096, 11152667, 137]);
    expect(viseme.morphAffectedVertexCount).toBe(7006);

    for (const s of SHIPPED_SAMPLES) {
      // 47 distinct targets on each of 8 body primitives: summed != distinct.
      expect(s.morphTargetCount).toBe(47);
      expect(s.morphTargetCountSummedAcrossPrimitives).toBe(376);
    }
  });

  it("ALL_MEASURED_MESH_BASELINES is the union and every sha256 is 64 hex chars", () => {
    expect(ALL_MEASURED_MESH_BASELINES).toHaveLength(6);
    for (const s of ALL_MEASURED_MESH_BASELINES) {
      expect(s.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
  });
});

describe("morph position buffer arithmetic (float32 xyz = 12 bytes/vertex/morph)", () => {
  it("GNM head: 52 OpenXR morphs vs 383 PCA morphs", () => {
    expect(
      evaluateMeshAgainstRuntimeBudget(gnmWithMorphs(52), QUEST3_WEBXR_RUNTIME_BUDGET).morphPositionBufferBytesPerActor,
    ).toBe(11120304);
    expect(
      evaluateMeshAgainstRuntimeBudget(gnmWithMorphs(383), QUEST3_WEBXR_RUNTIME_BUDGET).morphPositionBufferBytesPerActor,
    ).toBe(81905316);
    expect(
      evaluateMeshAgainstRuntimeBudget(gnmWithMorphs(0), QUEST3_WEBXR_RUNTIME_BUDGET).morphPositionBufferBytesPerActor,
    ).toBe(0);
  });

  it("honours a custom bytes-per-vertex (e.g. position+normal) and MPFB affected subsets", () => {
    const mpfbSubset = { ...gnmWithMorphs(47), morphAffectedVertexCount: 9791 };
    expect(
      evaluateMeshAgainstRuntimeBudget(mpfbSubset, QUEST3_WEBXR_RUNTIME_BUDGET).morphPositionBufferBytesPerActor,
    ).toBe(5522124);
    const wideBudget: MeshRuntimeBudget = { ...QUEST3_WEBXR_RUNTIME_BUDGET, morphTargetBytesPerVertex: 24 };
    expect(
      evaluateMeshAgainstRuntimeBudget(gnmWithMorphs(52), wideBudget).morphPositionBufferBytesPerActor,
    ).toBe(22240608);
  });
});

describe("morph eval model scaled from the 6.449 ms offline numpy baseline", () => {
  it("is exact at the baseline point and linear in morphs, vertices, actors and factor", () => {
    const evalAt = (morphTargetCount: number, actorCount?: number, morphEvaluationDeviceFactor?: number) =>
      evaluateMeshAgainstRuntimeBudget(gnmWithMorphs(morphTargetCount), QUEST3_WEBXR_RUNTIME_BUDGET, {
        morphEvaluationDeviceFactor: morphEvaluationDeviceFactor ?? 1,
        ...(actorCount === undefined ? {} : { actorCount }),
      }).estimatedMorphEvalMsPerFrame;
    expect(evalAt(383)).toBeCloseTo(6.449, 9);
    expect(evalAt(52)).toBeCloseTo((6.449 * 52) / 383, 9);
    expect(evalAt(0)).toBe(0);
    expect(evalAt(52, 4, 2)).toBeCloseTo(((6.449 * 52) / 383) * 8, 9);
  });
});

describe("Quest3/WebXR evaluator", () => {
  it("passes the baked GNM sample (0 morphs) and the 52-morph OpenXR head", () => {
    const baked = evaluateMeshAgainstRuntimeBudget(gnmWithMorphs(0), QUEST3_WEBXR_RUNTIME_BUDGET);
    expect(baked.withinBudget).toBe(true);
    expect(baked.verdict).toBe("pass");
    expect(baked.estimatedMorphEvalMsPerFrame).toBe(0);

    const openxr = evaluateMeshAgainstRuntimeBudget(
      gnmWithMorphs(52),
      QUEST3_WEBXR_RUNTIME_BUDGET,
    );
    expect(openxr.withinBudget).toBe(true);
    expect(openxr.morphPositionBufferBytesPerActor).toBe(11120304);
    expect(openxr.basePositionBytesPerActor).toBe(213852);
    expect(openxr.indexBytesPerActor).toBe(211944);
    expect(openxr.estimatedGpuBytesPerActor).toBe(11546100);
    expect(openxr.estimatedMorphEvalMsPerFrame).toBeCloseTo(((6.449 * 52) / 383) * 2, 6);
    expect(openxr.frameBudgetMs).toBeCloseTo(1000 / 90, 6);
    expect(openxr.checks.every((c) => c.passed)).toBe(true);
  });

  it("fails GNM with all 383 PCA morphs on morph count, buffer, GPU, eval fraction and frame", () => {
    const result = evaluateMeshAgainstRuntimeBudget(gnmWithMorphs(383), QUEST3_WEBXR_RUNTIME_BUDGET);
    expect(result.withinBudget).toBe(false);
    expect(result.verdict).toBe("fail");
    expect(result.morphPositionBufferBytesPerActor).toBe(81905316);
    expect(result.estimatedGpuBytesPerActor).toBe(82331112);
    expect(result.estimatedMorphEvalMsPerFrame).toBeCloseTo(12.898, 6);
    for (const id of [
      "morph-targets-per-actor",
      "morph-position-buffer-per-actor",
      "estimated-gpu-per-actor",
      "morph-eval-frame-fraction",
      "estimated-frame",
    ]) {
      expect(checkById(result, id).passed).toBe(false);
    }
    // Untouched dimensions still pass: the failure is morph-specific, not blanket.
    for (const id of ["triangles-per-actor", "vertices-per-actor", "primitives-per-actor", "raw-bytes-per-actor"]) {
      expect(checkById(result, id).passed).toBe(true);
    }
  });

  it("passes every shipped MPFB baseline (with body-only morph-affected vertices)", () => {
    for (const s of SHIPPED_SAMPLES) {
      const result = evaluateMeshAgainstRuntimeBudget(inputFromBaseline(s), QUEST3_WEBXR_RUNTIME_BUDGET);
      expect(result.withinBudget, s.id).toBe(true);
    }
  });

  it("without morphAffectedVertexCount the nurse fails the morph buffer (conservative default)", () => {
    const nurse = SHIPPED_SAMPLES[1] as MeasuredMeshBaseline;
    const { morphAffectedVertexCount: _dropped, ...rest } = inputFromBaseline(nurse);
    const result = evaluateMeshAgainstRuntimeBudget(rest, QUEST3_WEBXR_RUNTIME_BUDGET);
    expect(result.morphAffectedVertexCount).toBe(46999);
    expect(result.morphPositionBufferBytesPerActor).toBe(46999 * 47 * 12);
    expect(checkById(result, "morph-position-buffer-per-actor").passed).toBe(false);
  });
});

describe("CloudXR evaluator", () => {
  it("passes the 383-morph GNM head and all shipped MPFB baselines", () => {
    const gnm383 = evaluateMeshAgainstRuntimeBudget(gnmWithMorphs(383), CLOUDXR_RUNTIME_BUDGET);
    expect(gnm383.withinBudget).toBe(true);
    expect(gnm383.estimatedMorphEvalMsPerFrame).toBeCloseTo(6.449 * 0.25, 6);
    expect(checkById(gnm383, "morph-targets-per-actor").actual).toBe(383);
    for (const s of ALL_MEASURED_MESH_BASELINES) {
      expect(evaluateMeshAgainstRuntimeBudget(inputFromBaseline(s), CLOUDXR_RUNTIME_BUDGET).withinBudget, s.id).toBe(
        true,
      );
    }
  });

  it("states its limits: no Quest/CloudXR/clinical evidence claim", () => {
    const result = evaluateMeshAgainstRuntimeBudget(gnmWithMorphs(52), CLOUDXR_RUNTIME_BUDGET);
    expect(result.notEvidenceFor).toContain("physical Quest 3 readiness");
    expect(result.notEvidenceFor).toContain("clinical validity");
    expect(result.claimScope).toContain("configurable budget arithmetic");
  });
});

describe("evaluator options: actors, refresh, sharing, custom budgets, boundaries", () => {
  it("4 actors of 52-morph GNM breach the morph-eval fraction but not the total frame estimate", () => {
    const result = evaluateMeshAgainstRuntimeBudget(gnmWithMorphs(52), QUEST3_WEBXR_RUNTIME_BUDGET, {
      actorCount: 4,
    });
    expect(checkById(result, "morph-eval-frame-fraction").passed).toBe(false);
    expect(checkById(result, "estimated-frame").passed).toBe(true);
    expect(result.withinBudget).toBe(false);
  });

  it("sharing morph buffers across actors counts the morph buffer once in totals", () => {
    const shared = evaluateMeshAgainstRuntimeBudget(gnmWithMorphs(52), QUEST3_WEBXR_RUNTIME_BUDGET, {
      actorCount: 4,
      shareMorphPositionBuffersAcrossActors: true,
    });
    const unshared = evaluateMeshAgainstRuntimeBudget(gnmWithMorphs(52), QUEST3_WEBXR_RUNTIME_BUDGET, {
      actorCount: 4,
    });
    expect(shared.morphPositionBufferBytesTotal).toBe(shared.morphPositionBufferBytesPerActor);
    expect(unshared.morphPositionBufferBytesTotal).toBe(4 * unshared.morphPositionBufferBytesPerActor);
    expect(shared.estimatedGpuBytesTotal).toBeLessThan(unshared.estimatedGpuBytesTotal);
    // Morph ELEMENT eval is per-actor either way (weights differ per actor).
    expect(shared.estimatedMorphEvalMsPerFrame).toBeCloseTo(unshared.estimatedMorphEvalMsPerFrame, 9);
  });

  it("refreshHz override changes the frame budget (72 Hz and 120 Hz)", () => {
    const at72 = evaluateMeshAgainstRuntimeBudget(gnmWithMorphs(0), QUEST3_WEBXR_RUNTIME_BUDGET, {
      refreshHz: 72,
    });
    expect(at72.frameBudgetMs).toBeCloseTo(1000 / 72, 6);
    const at120 = evaluateMeshAgainstRuntimeBudget(gnmWithMorphs(0), QUEST3_WEBXR_RUNTIME_BUDGET, {
      refreshHz: 120,
    });
    expect(at120.frameBudgetMs).toBeCloseTo(1000 / 120, 6);
  });

  it("a customised budget can admit 383 morphs on Quest-class thresholds (configurability)", () => {
    const custom: MeshRuntimeBudget = {
      ...QUEST3_WEBXR_RUNTIME_BUDGET,
      maxMorphTargetsPerActor: 512,
      maxMorphPositionBufferBytesPerActor: 128 * 1024 * 1024,
      maxEstimatedGpuBytesPerActor: 256 * 1024 * 1024,
      morphEvaluationDeviceFactor: 0.25,
    };
    expect(evaluateMeshAgainstRuntimeBudget(gnmWithMorphs(383), custom).withinBudget).toBe(true);
  });

  it("limits are inclusive: exactly at the limit passes, one over fails", () => {
    const atLimit: MeshRuntimeInput = { ...gnmWithMorphs(0), triangleCount: 500000 };
    expect(checkById(evaluateMeshAgainstRuntimeBudget(atLimit, QUEST3_WEBXR_RUNTIME_BUDGET), "triangles-per-actor").passed).toBe(true);
    const over: MeshRuntimeInput = { ...gnmWithMorphs(0), triangleCount: 500001 };
    expect(checkById(evaluateMeshAgainstRuntimeBudget(over, QUEST3_WEBXR_RUNTIME_BUDGET), "triangles-per-actor").passed).toBe(false);
  });

  it("index width switches at 65536 vertices (Uint16 -> Uint32)", () => {
    const base: MeshRuntimeInput = {
      id: "probe",
      vertexCount: 65535,
      triangleCount: 10,
      primitiveCount: 1,
      morphTargetCount: 0,
      rawBytes: 1000,
      gzipBytes: 900,
    };
    expect(evaluateMeshAgainstRuntimeBudget(base, QUEST3_WEBXR_RUNTIME_BUDGET).indexBytesPerActor).toBe(60);
    expect(
      evaluateMeshAgainstRuntimeBudget({ ...base, vertexCount: 65536 }, QUEST3_WEBXR_RUNTIME_BUDGET)
        .indexBytesPerActor,
    ).toBe(120);
  });
});

describe("invalid inputs are rejected", () => {
  const valid = gnmWithMorphs(52);

  it.each([
    ["empty id", { ...valid, id: "  " }],
    ["zero vertices", { ...valid, vertexCount: 0 }],
    ["negative triangles", { ...valid, triangleCount: -1 }],
    ["fractional vertices", { ...valid, vertexCount: 17821.5 }],
    ["NaN raw bytes", { ...valid, rawBytes: Number.NaN }],
    ["negative gzip bytes", { ...valid, gzipBytes: -1 }],
    ["zero primitives", { ...valid, primitiveCount: 0 }],
    ["negative morphs", { ...valid, morphTargetCount: -1 }],
    ["negative joints", { ...valid, jointCount: -1 }],
    ["affected > vertices", { ...valid, morphAffectedVertexCount: valid.vertexCount + 1 }],
    ["affected 0 with morphs", { ...valid, morphAffectedVertexCount: 0 }],
  ])("rejects %s", (_label, bad) => {
    expect(() => evaluateMeshAgainstRuntimeBudget(bad, QUEST3_WEBXR_RUNTIME_BUDGET)).toThrow();
  });

  it("rejects non-object input and invalid options", () => {
    expect(() =>
      evaluateMeshAgainstRuntimeBudget(null as unknown as MeshRuntimeInput, QUEST3_WEBXR_RUNTIME_BUDGET),
    ).toThrow(TypeError);
    for (const opts of [
      { actorCount: 0 },
      { actorCount: 1.5 },
      { actorCount: -2 },
      { refreshHz: 0 },
      { refreshHz: -90 },
      { refreshHz: Number.POSITIVE_INFINITY },
      { refreshHz: 2000 },
      { morphEvaluationDeviceFactor: 0 },
      { morphEvaluationDeviceFactor: Number.NaN },
    ]) {
      expect(() => evaluateMeshAgainstRuntimeBudget(valid, QUEST3_WEBXR_RUNTIME_BUDGET, opts)).toThrow();
    }
  });

  it("rejects invalid budgets", () => {
    const badBudgets: MeshRuntimeBudget[] = [
      { ...QUEST3_WEBXR_RUNTIME_BUDGET, id: "" },
      { ...QUEST3_WEBXR_RUNTIME_BUDGET, refreshHz: 0 },
      { ...QUEST3_WEBXR_RUNTIME_BUDGET, maxMorphTargetsPerActor: 0 },
      { ...QUEST3_WEBXR_RUNTIME_BUDGET, maxMorphPositionBufferBytesPerActor: -1 },
      { ...QUEST3_WEBXR_RUNTIME_BUDGET, morphTargetBytesPerVertex: 0 },
      { ...QUEST3_WEBXR_RUNTIME_BUDGET, morphEvaluationDeviceFactor: 0 },
      { ...QUEST3_WEBXR_RUNTIME_BUDGET, maxMorphEvalFractionOfFrameBudget: 0 },
      { ...QUEST3_WEBXR_RUNTIME_BUDGET, maxMorphEvalFractionOfFrameBudget: 1.5 },
      { ...QUEST3_WEBXR_RUNTIME_BUDGET, trianglesPerSecond: 0 },
      { ...QUEST3_WEBXR_RUNTIME_BUDGET, millisecondsPerPrimitive: -0.1 },
    ];
    for (const b of badBudgets) {
      expect(() => evaluateMeshAgainstRuntimeBudget(valid, b)).toThrow();
    }
    expect(() =>
      evaluateMeshAgainstRuntimeBudget(valid, null as unknown as MeshRuntimeBudget),
    ).toThrow(TypeError);
  });

  it("rejects invalid morph sizing arguments through the evaluator", () => {
    expect(() =>
      evaluateMeshAgainstRuntimeBudget({ ...gnmWithMorphs(1), morphAffectedVertexCount: 0 }, QUEST3_WEBXR_RUNTIME_BUDGET),
    ).toThrow(RangeError);
    expect(() =>
      evaluateMeshAgainstRuntimeBudget(gnmWithMorphs(1), { ...QUEST3_WEBXR_RUNTIME_BUDGET, morphTargetBytesPerVertex: 0 }),
    ).toThrow(RangeError);
    expect(() =>
      evaluateMeshAgainstRuntimeBudget({ ...gnmWithMorphs(1), morphAffectedVertexCount: 10.5 }, QUEST3_WEBXR_RUNTIME_BUDGET),
    ).toThrow(TypeError);
    expect(() =>
      evaluateMeshAgainstRuntimeBudget(gnmWithMorphs(52), QUEST3_WEBXR_RUNTIME_BUDGET, { morphEvaluationDeviceFactor: Number.NaN }),
    ).toThrow(RangeError);
    expect(() =>
      evaluateMeshAgainstRuntimeBudget(gnmWithMorphs(52), QUEST3_WEBXR_RUNTIME_BUDGET, { actorCount: 0 }),
    ).toThrow(RangeError);
  });
});
