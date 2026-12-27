import { createGnmExpressionBridge, expressionWeightsForEmotion } from "@openclinxr/xr-dialogue/package-viseme";
import {
  createHumanoidEmotionExpressionState,
  type GeneratedHumanoidAnimationSlot,
  type HumanoidAnimationRuntimeContext,
  startHumanoidEmotionTransition,
  updateGeneratedHumanoidAnimations,
} from "@openclinxr/xr-humanoid-animation";
import { Bone, BoxGeometry, Group, Line, Mesh, MeshBasicMaterial, MeshStandardMaterial, PerspectiveCamera, Scene } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * The opt-in GNM bridge driven through the REAL animation loop: each frame
 * `updateGeneratedHumanoidAnimations` writes the slot cues first, then the
 * bridge update reads them. Real three Groups/Meshes throughout; Anny stays
 * the phenotype source of truth and the bridge stays off by default.
 */

const GNM16 = [
  "brow_inner_raise", "brow_outer_raise", "brow_lower", "upper_lid_raise",
  "lid_tighten", "eyes_close", "cheek_raise", "nose_wrinkle_upper_lip_raise",
  "lip_corner_pull", "lip_corner_depress", "lip_press", "lip_funnel_pucker",
  "jaw_drop", "lower_lip_depress", "lip_stretch", "chin_raise",
] as const;
const SENTINEL = 0.37;
const STEP_MS = 1000 / 60;

function gnmMesh(initial = SENTINEL): Mesh {
  const mesh = new Mesh(new BoxGeometry(), new MeshBasicMaterial());
  const names: string[] = [...GNM16, "tongueOut", "basis_neutral"];
  mesh.morphTargetDictionary = Object.fromEntries(names.map((name, i) => [name, i]));
  mesh.morphTargetInfluences = names.map(() => initial);
  return mesh;
}

function annyMesh(): Mesh {
  const mesh = new Mesh(new BoxGeometry(), new MeshBasicMaterial());
  const names = ["openclinxr_mouth_open", "openclinxr_brow_concern", "openclinxr_cheek_tension", "basis_neutral"];
  mesh.morphTargetDictionary = Object.fromEntries(names.map((name, i) => [name, i]));
  mesh.morphTargetInfluences = names.map(() => SENTINEL);
  return mesh;
}

function influenceOf(mesh: Mesh, name: string): number {
  return mesh.morphTargetInfluences![mesh.morphTargetDictionary![name]!]!;
}

function actor(actorId: string, meshes: Mesh[]) {
  const root = new Group();
  for (const mesh of meshes) root.add(mesh);
  const actorSlot = new Group();
  actorSlot.add(root);
  const slot: GeneratedHumanoidAnimationSlot = {
    actorId,
    assetId: `${actorId}-asset`,
    root,
    actorSlot,
    baseX: 0, baseY: 0, baseZ: 0, baseScaleX: 1, baseScaleY: 1, baseScaleZ: 1,
    baseRotationY: 0, phaseOffsetMs: 0,
    mouthCue: new Mesh(), gazeCue: new Line(), eyeFocusCue: new Group(), expressionCue: new Group(),
    emotionExpression: createHumanoidEmotionExpressionState({ deterministicClock: true }),
    sourceComparatorFreezeEnabled: false,
  };
  return { slot, root };
}

function context(slots: GeneratedHumanoidAnimationSlot[]): HumanoidAnimationRuntimeContext {
  return {
    slots,
    slotsByActorId: new Map(slots.map((s) => [s.actorId, s])),
    actorSlotsByActorId: new Map(slots.map((s) => [s.actorId, s.actorSlot])),
    virtualDeviceSlotsByActorId: new Map(),
    activeVirtualDeviceSpeechByActorId: new Map(),
    runtimePatientActorId: () => "patient",
    runtimeFamilyActorId: () => "family",
    runtimeClinicalTeamActorId: () => "nurse",
    runtimeActorRole: () => undefined,
    isPediatricAsthmaRuntimeScenario: () => false,
    shouldUseCleanHumanoidSourceComparatorCapture: () => false,
    humanoidDialogueDurationMs: () => 2000,
    applyIdlePosture: () => {},
    applyRolePosture: () => {},
    seatedClipPerforming: () => false,
    resolveGazeTargetWorld: (_speech, camera) => camera.position.clone(),
    normalizeLiveEmotion: () => "neutral",
    liveTurnForCue: () => undefined,
    bundleTurnsForScenario: () => [],
    runtimeTurnForTraceTag: () => undefined,
    isDeterministicCaptureClock: () => true,
    isMouthGazePoseReviewCaptureMode: () => false,
    selectedCaptureMode: () => "",
    selectedHumanoidSourceComparator: () => null,
    scenarioIdForEvidence: () => "test",
    comparatorScenarioId: () => "test",
    assetPathForSlot: () => "test.glb",
    animationPlaybackForSlot: () => undefined,
    morphTargetAppliedTargetCount: () => 0,
    visemeTimelineComparatorEvidencePresent: () => false,
    emotionTransitionCuePresent: () => false,
    currentSpeechEvidence: () => undefined,
    recordActingCueEvidence: () => {},
  };
}

type Bridge = ReturnType<typeof createGnmExpressionBridge>;

function step(ctx: HumanoidAnimationRuntimeContext, bridge: Bridge, scene: Scene, camera: PerspectiveCamera, nowMs: number, deltaSeconds = 1 / 60) {
  updateGeneratedHumanoidAnimations(ctx, deltaSeconds, nowMs, camera);
  return bridge.update({ slots: ctx.slots, scene, camera, nowMs, deltaSeconds });
}

function runFrames(ctx: HumanoidAnimationRuntimeContext, bridge: Bridge, scene: Scene, camera: PerspectiveCamera, fromMs: number, frames: number) {
  let result = step(ctx, bridge, scene, camera, fromMs);
  for (let i = 1; i < frames; i += 1) {
    result = step(ctx, bridge, scene, camera, fromMs + i * STEP_MS);
  }
  return result;
}

function patientStep(ctx: HumanoidAnimationRuntimeContext, bridge: Bridge, scene: Scene, camera: PerspectiveCamera, nowMs: number, patientActorId: string | null | undefined = "patient", deltaSeconds = 1 / 60) {
  updateGeneratedHumanoidAnimations(ctx, deltaSeconds, nowMs, camera);
  return bridge.update({ slots: ctx.slots, patientActorId, scene, camera, nowMs, deltaSeconds });
}

function runPatientFrames(ctx: HumanoidAnimationRuntimeContext, bridge: Bridge, scene: Scene, camera: PerspectiveCamera, fromMs: number, frames: number, patientActorId: string | null | undefined = "patient") {
  let result = patientStep(ctx, bridge, scene, camera, fromMs, patientActorId);
  for (let i = 1; i < frames; i += 1) {
    result = patientStep(ctx, bridge, scene, camera, fromMs + i * STEP_MS, patientActorId);
  }
  return result;
}

function speak(slot: GeneratedHumanoidAnimationSlot, nowMs: number, durationMs = 4000, viseme = "open"): void {
  slot.activeSpeech = {
    actorId: slot.actorId,
    assetId: slot.assetId,
    gazeTargetKind: "learner_camera",
    gazeTargetActorId: null,
    text: "hello",
    emotion: slot.emotionExpression.targetEmotion,
    emotionContext: { emotion: slot.emotionExpression.targetEmotion, source: "plan_missing", baselineMood: [], cueIds: [] },
    phonemeSequence: ["h", "eh"],
    visemeSequence: [viseme],
    startedAtMs: nowMs,
    durationMs,
  };
}

async function flushLoad(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await Promise.resolve();
}

type PatientTransferDebug = {
  active: boolean;
  mode: string;
  patientActorId: string | null;
  meshCount: number;
  appliedCount: number;
  nonZeroCount: number;
  maxWeight: number;
  lastGnmWeights: Record<string, number>;
};

function patientDebug(): PatientTransferDebug | undefined {
  return (globalThis as { __openClinXrGnmPatientTransfer?: PatientTransferDebug })[
    "__openClinXrGnmPatientTransfer"
  ];
}

function deletePatientDebug(): void {
  delete (globalThis as { __openClinXrGnmPatientTransfer?: PatientTransferDebug })[
    "__openClinXrGnmPatientTransfer"
  ];
}

afterEach(() => {
  vi.restoreAllMocks();
  deletePatientDebug();
});

describe("GNM bridge default OFF", () => {
  it("touches nothing and never calls the loader when not opted in", () => {
    const mesh = gnmMesh();
    const { slot } = actor("patient", [mesh]);
    const ctx = context([slot]);
    const scene = new Scene();
    const camera = new PerspectiveCamera(55);
    const loadHead = vi.fn(async () => ({ scene: new Group(), parser: { json: {} } }));
    const bridge = createGnmExpressionBridge({ loadHead });
    speak(slot, 1000);
    const result = runFrames(ctx, bridge, scene, camera, 1000, 30);
    expect(result).toEqual({ enabled: false, appliedMeshes: 0, appliedTargets: 0, headLoaded: false, cue: null });
    expect(loadHead).not.toHaveBeenCalled();
    expect(scene.userData["openClinXrGnmExpression"]).toBeUndefined();
    // The real loop wrote only Anny/FACS names; every GNM influence is the sentinel.
    for (const name of GNM16) expect(influenceOf(mesh, name), name).toBe(SENTINEL);
    expect(influenceOf(mesh, "tongueOut")).toBe(SENTINEL);
  });
});

describe("GNM bridge live drive through the real loop", () => {
  it("speaking frames open the jaw (capped at 0.3), then speech end releases the mouth to 0", () => {
    const mesh = gnmMesh(0);
    const { slot } = actor("patient", [mesh]);
    const ctx = context([slot]);
    const scene = new Scene();
    const camera = new PerspectiveCamera(55);
    const bridge = createGnmExpressionBridge({ search: "?gnmExpressionMode=1" });
    speak(slot, 1000, 1000);
    runFrames(ctx, bridge, scene, camera, 1000, 30);
    expect(influenceOf(mesh, "jaw_drop")).toBeGreaterThan(0.29);
    expect(influenceOf(mesh, "jaw_drop")).toBeLessThanOrEqual(0.3);
    expect(influenceOf(mesh, "tongueOut")).toBe(0);
    // Run past speech end plus a settle window: the mouth releases fully.
    runFrames(ctx, bridge, scene, camera, 1000 + 30 * STEP_MS, 120);
    expect(slot.activeSpeech).toBeUndefined();
    expect(influenceOf(mesh, "jaw_drop")).toBe(0);
    expect(influenceOf(mesh, "lower_lip_depress")).toBe(0);
  });

  it("a closed viseme seals the lips with the jaw shut", () => {
    const mesh = gnmMesh(0);
    const { slot } = actor("patient", [mesh]);
    const ctx = context([slot]);
    const bridge = createGnmExpressionBridge({ search: "?gnmExpressionMode=1" });
    speak(slot, 1000, 4000, "closed");
    runFrames(ctx, bridge, new Scene(), new PerspectiveCamera(55), 1000, 30);
    expect(influenceOf(mesh, "lip_press")).toBeGreaterThan(0.85);
    expect(influenceOf(mesh, "jaw_drop")).toBeLessThanOrEqual(0.04);
  });

  it("idle neutral returns every GNM influence to 0 (at a no-blink frame)", () => {
    const mesh = gnmMesh();
    const { slot } = actor("patient", [mesh]);
    const ctx = context([slot]);
    const scene = new Scene();
    const camera = new PerspectiveCamera(55);
    const bridge = createGnmExpressionBridge({ search: "?gnmExpressionMode=1" });
    // Poison the stale runtime cue with an open viseme; idle must ignore it.
    slot.root.userData["openClinXrRuntimeExpressionCue"] = {
      currentViseme: "open",
      mouthOpenness: 0.78,
      expressionWeights: { mouthOpen: 0.9, browConcern: 0.9, cheekTension: 0.9 },
    };
    let settledAtNoBlink = false;
    for (let frame = 0; frame < 400 && !settledAtNoBlink; frame += 1) {
      step(ctx, bridge, scene, camera, frame * STEP_MS);
      const blink = (slot.root.userData["openClinXrFaceRigRuntimeCue"] as { blinkIntensity?: number } | undefined)?.blinkIntensity ?? 0;
      if (frame > 120 && blink === 0) {
        settledAtNoBlink = true;
        for (const name of GNM16) expect(influenceOf(mesh, name), name).toBe(0);
      }
    }
    expect(settledAtNoBlink).toBe(true);
  });

  it("a blink drives eyes_close close to 1 and back to 0", () => {
    const mesh = gnmMesh(0);
    const { slot } = actor("patient", [mesh]);
    const ctx = context([slot]);
    const scene = new Scene();
    const camera = new PerspectiveCamera(55);
    const bridge = createGnmExpressionBridge({ search: "?gnmExpressionMode=1" });
    let peak = 0;
    let peakFrame = -1;
    let backToZero = false;
    for (let frame = 0; frame < 2400; frame += 1) {
      step(ctx, bridge, scene, camera, frame * STEP_MS);
      const eyes = influenceOf(mesh, "eyes_close");
      if (eyes > peak) {
        peak = eyes;
        peakFrame = frame;
      }
      if (peakFrame >= 0 && frame > peakFrame && eyes < 0.001) {
        backToZero = true;
        break;
      }
    }
    expect(peak).toBeGreaterThan(0.9);
    expect(backToZero).toBe(true);
  });

  it("an emotion change has no single-frame jump above 0.35 at 60 fps", () => {
    const mesh = gnmMesh(0);
    const { slot } = actor("patient", [mesh]);
    const ctx = context([slot]);
    const scene = new Scene();
    const camera = new PerspectiveCamera(55);
    const bridge = createGnmExpressionBridge({ search: "?gnmExpressionMode=1" });
    runFrames(ctx, bridge, scene, camera, 0, 30);
    const neutralBrow = influenceOf(mesh, "brow_lower");
    startHumanoidEmotionTransition(slot, "pain", 30 * STEP_MS);
    let previous = GNM16.map((name) => influenceOf(mesh, name));
    let worstJump = 0;
    for (let frame = 30; frame < 240; frame += 1) {
      step(ctx, bridge, scene, camera, frame * STEP_MS);
      const current = GNM16.map((name) => influenceOf(mesh, name));
      current.forEach((value, i) => {
        worstJump = Math.max(worstJump, Math.abs(value - (previous[i] ?? 0)));
      });
      previous = current;
    }
    expect(worstJump).toBeLessThanOrEqual(0.35);
    expect(influenceOf(mesh, "brow_lower")).toBeGreaterThan(neutralBrow + 0.2);
  });

  it("an Anny-only mesh is never written by the bridge and warns exactly once", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const mesh = annyMesh();
    const { slot } = actor("patient", [mesh]);
    const ctx = context([slot]);
    const scene = new Scene();
    const camera = new PerspectiveCamera(55);
    const loadHead = vi.fn(async () => ({ scene: new Group(), parser: { json: {} } }));
    const bridge = createGnmExpressionBridge({ search: "?gnmExpressionMode=1", loadHead });
    runFrames(ctx, bridge, scene, camera, 0, 5);
    await flushLoad();
    runFrames(ctx, bridge, scene, camera, 5 * STEP_MS, 10);
    expect(loadHead).toHaveBeenCalledTimes(1);
    expect(loadHead).toHaveBeenCalledWith("/generated-humanoids/gnm_head_compact_16.glb");
    // The loop owns the openclinxr_* names; the basis sentinel proves the bridge never wrote this mesh.
    expect(influenceOf(mesh, "basis_neutral")).toBe(SENTINEL);
    const gnmWarnings = warn.mock.calls.filter(([message]) => String(message).includes("[gnm-expression]"));
    expect(gnmWarnings).toHaveLength(1);
    expect(String(gnmWarnings[0]?.[0])).toContain("no GNM morph targets matched");
  });
});

describe("GNM head load", () => {
  it("a failed head load warns once, names the export command, and slot drive continues", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const mesh = gnmMesh(0);
    const { slot } = actor("patient", [mesh]);
    const ctx = context([slot]);
    const scene = new Scene();
    const camera = new PerspectiveCamera(55);
    const loadHead = vi.fn(async () => {
      throw new Error("404");
    });
    const bridge = createGnmExpressionBridge({ search: "?gnmExpressionMode=1", loadHead });
    speak(slot, 1000);
    runFrames(ctx, bridge, scene, camera, 1000, 5);
    await flushLoad();
    const result = runFrames(ctx, bridge, scene, camera, 1000 + 5 * STEP_MS, 20);
    expect(loadHead).toHaveBeenCalledTimes(1);
    expect(result.headLoaded).toBe(false);
    expect(influenceOf(mesh, "jaw_drop")).toBeGreaterThan(0.08);
    const warnings = warn.mock.calls.map(([message]) => String(message)).filter((m) => m.includes("[gnm-expression]"));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("export_compact_16_glb.py --output apps/ui-xr/public/generated-humanoids/gnm_head_compact_16.glb");
  });

  it("assigns a fresh clean MeshStandardMaterial when the GLB declares no material", async () => {
    const sharedDefault = new MeshStandardMaterial({ color: 0xffffff });
    const headMesh = gnmMesh(0);
    headMesh.material = sharedDefault;
    const headScene = new Group();
    headScene.add(headMesh);
    const bridge = createGnmExpressionBridge({
      search: "?gnmExpressionMode=1",
      loadHead: async () => ({ scene: headScene, parser: { json: {} } }),
    });
    const scene = new Scene();
    const camera = new PerspectiveCamera(55);
    bridge.update({ slots: [], scene, camera, nowMs: 0, deltaSeconds: 1 / 60 });
    await flushLoad();
    bridge.update({ slots: [], scene, camera, nowMs: STEP_MS, deltaSeconds: 1 / 60 });
    expect(headMesh.material).not.toBe(sharedDefault);
    expect(headMesh.material).toBeInstanceOf(MeshStandardMaterial);
    const material = headMesh.material as MeshStandardMaterial;
    expect(material.roughness).toBeCloseTo(0.6);
    expect(material.metalness).toBe(0);
    expect(material.color.getHex()).not.toBe(0xffffff);
    expect(material.vertexColors).toBe(false);
    expect(headMesh.frustumCulled).toBe(false);
  });

  it("keeps the GLB material when the parsed JSON declares materials", async () => {
    const declared = new MeshStandardMaterial({ color: 0x123456 });
    const headMesh = gnmMesh(0);
    headMesh.material = declared;
    const headScene = new Group();
    headScene.add(headMesh);
    const bridge = createGnmExpressionBridge({
      search: "?gnmExpressionMode=1",
      loadHead: async () => ({ scene: headScene, parser: { json: { materials: [{ name: "skin" }] } } }),
    });
    const scene = new Scene();
    const camera = new PerspectiveCamera(55);
    bridge.update({ slots: [], scene, camera, nowMs: 0, deltaSeconds: 1 / 60 });
    await flushLoad();
    expect(headMesh.material).toBe(declared);
  });
});

function tinyGlbWithMorphs(): ArrayBuffer {
  const positions = new Float32Array([0, 0, 0, 0.1, 0, 0, 0, 0.1, 0]);
  const bin = new Uint8Array(new Float32Array([...positions, ...positions, ...positions]).buffer);
  const accessor = (bufferView: number) => ({ bufferView, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [0.1, 0.1, 0] });
  const json = {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: "head" }],
    buffers: [{ byteLength: bin.byteLength }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 36 },
      { buffer: 0, byteOffset: 36, byteLength: 36 },
      { buffer: 0, byteOffset: 72, byteLength: 36 },
    ],
    accessors: [accessor(0), accessor(1), accessor(2)],
    meshes: [{
      primitives: [{ attributes: { POSITION: 0 }, targets: [{ POSITION: 1 }, { POSITION: 2 }], mode: 4 }],
      weights: [0, 0],
      extras: { targetNames: ["jaw_drop", "eyes_close"] },
    }],
  };
  const jsonBytes = new TextEncoder().encode(JSON.stringify(json));
  const jsonPad = (4 - (jsonBytes.byteLength % 4)) % 4;
  const binPad = (4 - (bin.byteLength % 4)) % 4;
  const total = 12 + 8 + jsonBytes.byteLength + jsonPad + 8 + bin.byteLength + binPad;
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, total, true);
  let offset = 12;
  view.setUint32(offset, jsonBytes.byteLength + jsonPad, true);
  view.setUint32(offset + 4, 0x4e4f534a, true);
  offset += 8;
  out.set(jsonBytes, offset);
  out.fill(0x20, offset + jsonBytes.byteLength, offset + jsonBytes.byteLength + jsonPad);
  offset += jsonBytes.byteLength + jsonPad;
  view.setUint32(offset, bin.byteLength + binPad, true);
  view.setUint32(offset + 4, 0x004e4942, true);
  offset += 8;
  out.set(bin, offset);
  return out.buffer;
}

describe("GNM head through the real GLTFLoader", () => {
  it("parses a small in-memory GLB (runs under node), mounts it named on the camera, and poses it", async () => {
    const glb = tinyGlbWithMorphs();
    const loadHead = vi.fn(async () => new GLTFLoader().parseAsync(glb, ""));
    const bridge = createGnmExpressionBridge({ search: "?gnmExpressionMode=1&gnmCue=speaking", loadHead });
    const scene = new Scene();
    const camera = new PerspectiveCamera(55);
    bridge.update({ slots: [], scene, camera, nowMs: 0, deltaSeconds: 1 / 60 });
    await flushLoad();
    const record = bridge.update({ slots: [], scene, camera, nowMs: STEP_MS, deltaSeconds: 1 / 60 });
    expect(loadHead).toHaveBeenCalledWith("/generated-humanoids/gnm_head_compact_16.glb");
    const head = camera.getObjectByName("openclinxr.gnm-head");
    expect(head).toBeDefined();
    expect(head?.parent).toBe(camera);
    expect(head?.position.z).toBeCloseTo(-0.5);
    expect(record.headLoaded).toBe(true);
    const headMesh = head?.getObjectByName("head") as Mesh | undefined;
    expect(headMesh?.morphTargetDictionary).toMatchObject({ jaw_drop: 0, eyes_close: 1 });
    // speaking cue: jaw_drop = 1.0 geometry review pose, no smoothing.
    expect(headMesh?.morphTargetInfluences?.[0]).toBe(1);
    expect(headMesh?.morphTargetInfluences?.[1]).toBe(0);
    expect(headMesh?.material).toBeInstanceOf(MeshStandardMaterial);
    expect(scene.userData["openClinXrGnmExpression"]).toMatchObject({ headLoaded: true, cue: "speaking" });
  });
});

describe("deterministic gnmCue poses (head only, no smoothing, no blink)", () => {
  async function cueHeadMesh(cue: string): Promise<Mesh> {
    const headMesh = gnmMesh();
    const headScene = new Group();
    headScene.add(headMesh);
    const bridge = createGnmExpressionBridge({
      search: `?gnmExpressionMode=1&gnmCue=${cue}`,
      loadHead: async () => ({ scene: headScene, parser: { json: {} } }),
    });
    const scene = new Scene();
    const camera = new PerspectiveCamera(55);
    bridge.update({ slots: [], scene, camera, nowMs: 0, deltaSeconds: 1 / 60 });
    await flushLoad();
    bridge.update({ slots: [], scene, camera, nowMs: STEP_MS, deltaSeconds: 1 / 60 });
    bridge.update({ slots: [], scene, camera, nowMs: 2 * STEP_MS, deltaSeconds: 1 / 60 });
    return headMesh;
  }

  it("neutral zeroes every influence", async () => {
    const mesh = await cueHeadMesh("neutral");
    for (const name of GNM16) expect(influenceOf(mesh, name), name).toBe(0);
    expect(influenceOf(mesh, "tongueOut")).toBe(SENTINEL);
  });

  it("speaking writes jaw_drop = 1.0 and nothing else", async () => {
    const mesh = await cueHeadMesh("speaking");
    expect(influenceOf(mesh, "jaw_drop")).toBe(1);
    for (const name of GNM16.filter((n) => n !== "jaw_drop")) expect(influenceOf(mesh, name), name).toBe(0);
  });

  it("eyes_close writes eyes_close = 1.0 and nothing else", async () => {
    const mesh = await cueHeadMesh("eyes_close");
    expect(influenceOf(mesh, "eyes_close")).toBe(1);
    for (const name of GNM16.filter((n) => n !== "eyes_close")) expect(influenceOf(mesh, name), name).toBe(0);
  });

  it("pain writes the resolver pain weights (jaw still capped, no lip press at rest)", async () => {
    const mesh = await cueHeadMesh("pain");
    expect(influenceOf(mesh, "brow_lower")).toBeGreaterThan(0.6);
    expect(influenceOf(mesh, "nose_wrinkle_upper_lip_raise")).toBeGreaterThan(0.3);
    expect(influenceOf(mesh, "eyes_close")).toBeGreaterThan(0.3);
    expect(influenceOf(mesh, "jaw_drop")).toBeLessThanOrEqual(0.3);
    expect(influenceOf(mesh, "jaw_drop")).toBeGreaterThan(0.05);
    expect(influenceOf(mesh, "lip_press")).toBe(0);
  });
});

function attachStep(
  bridge: Bridge,
  slots: GeneratedHumanoidAnimationSlot[],
  scene: Scene,
  camera: PerspectiveCamera,
  patientActorId: string | null | undefined,
  nowMs = 0,
) {
  return bridge.update({ slots, patientActorId, scene, camera, nowMs, deltaSeconds: 1 / 60 });
}

function attachHeadGroup(scene: Scene, camera: PerspectiveCamera): Group {
  const head = scene.getObjectByName("openclinxr.gnm-head") ?? camera.getObjectByName("openclinxr.gnm-head");
  if (!head) throw new Error("GNM head group not found");
  return head as Group;
}

function attachSetup(search: string) {
  const headMesh = gnmMesh(0);
  const headScene = new Group();
  headScene.add(headMesh);
  const loadHead = vi.fn(async () => ({ scene: headScene, parser: { json: {} } }));
  const scene = new Scene();
  const camera = new PerspectiveCamera(55);
  const bridge = createGnmExpressionBridge({ search, loadHead });
  return { headMesh, loadHead, scene, camera, bridge };
}

function attachBoneRig(actorId: string, kind: "anny" | "mpfb", position: [number, number, number]) {
  const { slot, root } = actor(actorId, []);
  const neck = new Bone();
  neck.name = kind === "mpfb" ? "neck03" : "neck";
  const head = new Bone();
  head.name = "head";
  if (kind === "mpfb") {
    const tilt = (63 * Math.PI) / 180;
    neck.rotation.x = tilt;
    head.rotation.x = -tilt;
  }
  neck.add(head);
  root.add(neck);
  root.position.set(...position);
  return { slot, root, neck, head };
}

describe("GNM camera-mode regressions kept from patient-attach suite", () => {
  it("1. camera mode alone keeps the head on the camera even with a patient head bone", async () => {
    const { scene, camera, bridge } = attachSetup("?gnmExpressionMode=1");
    const patient = attachBoneRig("patient", "anny", [1, 1.2, 0]);
    scene.add(patient.slot.actorSlot);
    attachStep(bridge, [patient.slot], scene, camera, "patient", 0);
    await flushLoad();
    attachStep(bridge, [patient.slot], scene, camera, "patient", STEP_MS);
    const head = attachHeadGroup(scene, camera);
    expect(head.parent).toBe(camera);
    expect(head.position.toArray()).toEqual([0, 0, -0.5]);
    expect(head.userData["gnmAttachMode"]).toBe("camera");
    expect(scene.userData["openClinXrGnmExpression"]).toMatchObject({ attachTarget: "camera" });
  });

  it("unknown gnmAttach=dog warns once and stays on the camera", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { scene, camera, bridge } = attachSetup("?gnmExpressionMode=1&gnmAttach=dog");
    const patient = attachBoneRig("patient", "anny", [1, 1, 0]);
    scene.add(patient.slot.actorSlot);
    attachStep(bridge, [patient.slot], scene, camera, "patient", 0);
    await flushLoad();
    attachStep(bridge, [patient.slot], scene, camera, "patient", STEP_MS);
    attachStep(bridge, [patient.slot], scene, camera, "patient", 2 * STEP_MS);
    const head = attachHeadGroup(scene, camera);
    expect(head.parent).toBe(camera);
    expect(head.userData["gnmAttachMode"]).toBe("camera");
    expect(scene.userData["openClinXrGnmExpression"]).toMatchObject({ attachTarget: "camera" });
    expect(warn.mock.calls.map(([m]) => String(m)).filter((m) => m.includes("unknown gnmAttach"))).toHaveLength(1);
  });
});

// Real Anny/MPFB2 morph layouts (the 47-name body list mirrors
// gnm-anny-expression-transfer.test.ts). Meshes sit in a nested group, as
// real GLBs nest them under the slot root.
const BODY_TARGETS = [
  "eye-left-closure",
  "eye-left-opened-up",
  "eye-left-slit",
  "eye-right-closure",
  "eye-right-opened-up",
  "eye-right-slit",
  "eyebrows-left-down",
  "eyebrows-left-extern-up",
  "eyebrows-left-inner-up",
  "eyebrows-left-up",
  "eyebrows-right-down",
  "eyebrows-right-extern-up",
  "eyebrows-right-inner-up",
  "eyebrows-right-up",
  "mouth-compression",
  "mouth-corner-puller",
  "mouth-depression-retraction",
  "mouth-depression-retraction.001",
  "mouth-elevation",
  "mouth-eversion",
  "mouth-open",
  "mouth-parling",
  "mouth-part-later",
  "mouth-protusion",
  "mouth-pursing",
  "mouth-retraction",
  "mouth-upward-retraction",
  "neck-platysma",
  "nose-compression-uncompress",
  "nose-depression",
  "nose-left-dilatation",
  "nose-left-elevation",
  "viseme_aa",
  "viseme_CH",
  "viseme_DD",
  "viseme_E",
  "viseme_FF",
  "viseme_I",
  "viseme_kk",
  "viseme_nn",
  "viseme_O",
  "viseme_PP",
  "viseme_RR",
  "viseme_sil",
  "viseme_SS",
  "viseme_TH",
  "viseme_U",
] as const;

const EYELASH_TARGETS = ["eye-left-closure", "eye-right-closure"] as const;
const TEETH_TARGETS = ["viseme_aa", "viseme_E", "viseme_I", "viseme_O", "viseme_U", "viseme_FF", "viseme_PP"] as const;
const EYEBROW_TARGETS = [
  "eyebrows-left-down",
  "eyebrows-right-down",
  "eyebrows-left-extern-up",
  "eyebrows-right-extern-up",
  "eyebrows-left-inner-up",
  "eyebrows-right-inner-up",
  "eyebrows-left-up",
  "eyebrows-right-up",
] as const;

function morphMesh(names: readonly string[], fill = SENTINEL): Mesh {
  const mesh = new Mesh(new BoxGeometry(), new MeshBasicMaterial());
  mesh.morphTargetDictionary = Object.fromEntries(names.map((name, i) => [name, i]));
  mesh.morphTargetInfluences = names.map(() => fill);
  return mesh;
}

function patientLayoutActor(actorId: string, pediatric: boolean) {
  const { slot, root } = actor(actorId, []);
  const nested = new Group();
  nested.name = "patient-inner";
  root.add(nested);
  const body = morphMesh(BODY_TARGETS);
  body.name = "body";
  nested.add(body);
  const eyelash = morphMesh(EYELASH_TARGETS);
  eyelash.name = "eyelash";
  nested.add(eyelash);
  const teeth = morphMesh(TEETH_TARGETS);
  teeth.name = "teeth";
  nested.add(teeth);
  let eyebrow: Mesh | undefined;
  if (pediatric) {
    eyebrow = morphMesh(EYEBROW_TARGETS);
    eyebrow.name = "eyebrow";
    nested.add(eyebrow);
  }
  const meshes = eyebrow ? [body, eyelash, teeth, eyebrow] : [body, eyelash, teeth];
  return { slot, root, nested, body, eyelash, teeth, eyebrow, meshes };
}

function allInfluences(meshes: readonly Mesh[]): number[] {
  return meshes.flatMap((mesh) => mesh.morphTargetInfluences ?? []);
}

function patientSetup(pediatric: boolean, search = "?gnmExpressionMode=1&gnmAttach=patient") {
  const layout = patientLayoutActor("patient", pediatric);
  const scene = new Scene();
  const camera = new PerspectiveCamera(55);
  const loadHead = vi.fn(async () => ({ scene: new Group(), parser: { json: {} } }));
  const bridge = createGnmExpressionBridge({ search, loadHead });
  return { ...layout, scene, camera, loadHead, bridge };
}

describe("GNM patient Anny transfer mode", () => {
  for (const pediatric of [false, true] as const) {
    const layoutName = pediatric ? "pediatric" : "adult";

    it(`1. never calls loadHead and mounts nothing (${layoutName})`, async () => {
      const { slot, scene, camera, loadHead, bridge } = patientSetup(pediatric);
      const ctx = context([slot]);
      const sceneChildren = [...scene.children];
      const cameraChildren = [...camera.children];
      runPatientFrames(ctx, bridge, scene, camera, 1000, 30);
      await flushLoad();
      runPatientFrames(ctx, bridge, scene, camera, 1000 + 30 * STEP_MS, 10);
      expect(loadHead).not.toHaveBeenCalled();
      expect(scene.getObjectByName("openclinxr.gnm-head")).toBeUndefined();
      expect(camera.getObjectByName("openclinxr.gnm-head")).toBeUndefined();
      expect(scene.children).toEqual(sceneChildren);
      expect(camera.children).toEqual(cameraChildren);
    });

    it(`2. pain at idle writes the exact mapped weights onto the patient's own meshes (${layoutName})`, () => {
      const { slot, body, eyelash, teeth, eyebrow, scene, camera, bridge } = patientSetup(pediatric);
      const ctx = context([slot]);
      startHumanoidEmotionTransition(slot, "pain", 0);
      runPatientFrames(ctx, bridge, scene, camera, 0, 360);
      const debug = patientDebug();
      expect(debug).toMatchObject({ active: true, mode: "anny-transfer", patientActorId: "patient" });
      const w = debug?.lastGnmWeights;
      expect(w).toBeDefined();
      const weights = w!;
      expect(weights["brow_lower"]).toBeGreaterThan(0.3);
      expect(weights["eyes_close"]).toBeLessThan(0.8);
      const innerUp = 0.7 * (weights["brow_inner_raise"]! * (1 - 0.35 * weights["brow_lower"]!));
      const outerUp = weights["brow_outer_raise"]! * (1 - 0.35 * weights["brow_lower"]!);
      const cornerPull = Math.max(0, weights["lip_corner_pull"]! - 0.5 * weights["lip_corner_depress"]!);
      const cornerDepress = Math.max(0, weights["lip_corner_depress"]! - 0.5 * weights["lip_corner_pull"]!);
      const slit = Math.max(0.5 * weights["lid_tighten"]!, 0.25 * weights["cheek_raise"]!) * (1 - weights["eyes_close"]!);
      const jaw = Math.min(weights["jaw_drop"]!, 0.3);

      expect(influenceOf(body, "eyebrows-left-down")).toBe(0.6 * weights["brow_lower"]!);
      expect(influenceOf(body, "eyebrows-right-down")).toBe(0.6 * weights["brow_lower"]!);
      expect(influenceOf(body, "eyebrows-left-inner-up")).toBe(innerUp);
      expect(influenceOf(body, "eyebrows-right-inner-up")).toBe(innerUp);
      expect(influenceOf(body, "eyebrows-left-extern-up")).toBe(outerUp);
      expect(influenceOf(body, "eyebrows-left-up")).toBe(0.6 * outerUp);
      expect(influenceOf(body, "eye-left-closure")).toBe(0.45 * weights["eyes_close"]!);
      expect(influenceOf(body, "eye-right-closure")).toBe(0.45 * weights["eyes_close"]!);
      expect(influenceOf(body, "eye-left-slit")).toBe(slit);
      expect(influenceOf(body, "eye-left-opened-up")).toBe(weights["upper_lid_raise"]! * (1 - weights["eyes_close"]!));
      expect(influenceOf(body, "mouth-open")).toBe(jaw);
      expect(influenceOf(body, "mouth-corner-puller")).toBe(0.7 * cornerPull);
      expect(influenceOf(body, "mouth-depression-retraction")).toBe(0.45 * cornerDepress);
      expect(influenceOf(body, "mouth-depression-retraction.001")).toBe(0);
      expect(influenceOf(body, "nose-left-elevation")).toBe(0);
      expect(influenceOf(body, "nose-compression-uncompress")).toBe(0.45 * weights["nose_wrinkle_upper_lip_raise"]!);
      expect(influenceOf(body, "mouth-elevation")).toBe(
        Math.max(0.22 * weights["nose_wrinkle_upper_lip_raise"]!, 0.25 * weights["chin_raise"]!),
      );
      expect(influenceOf(body, "mouth-eversion")).toBe(0.22 * weights["lower_lip_depress"]!);
      expect(influenceOf(body, "mouth-part-later")).toBe(0.18 * weights["lower_lip_depress"]!);
      expect(influenceOf(body, "mouth-compression")).toBe(weights["lip_press"]);
      expect(influenceOf(body, "mouth-parling")).toBe(SENTINEL);

      expect(influenceOf(eyelash, "eye-left-closure")).toBe(0.45 * weights["eyes_close"]!);
      expect(influenceOf(eyelash, "eye-right-closure")).toBe(0.45 * weights["eyes_close"]!);
      expect(influenceOf(teeth, "viseme_aa")).toBe(0.65 * jaw);

      if (pediatric) {
        expect(eyebrow).toBeDefined();
        const browMesh = eyebrow!;
        expect(influenceOf(browMesh, "eyebrows-left-down")).toBe(0.6 * weights["brow_lower"]!);
        expect(influenceOf(browMesh, "eyebrows-right-down")).toBe(0.6 * weights["brow_lower"]!);
        expect(influenceOf(browMesh, "eyebrows-left-inner-up")).toBe(innerUp);
        expect(influenceOf(browMesh, "eyebrows-left-extern-up")).toBe(outerUp);
        expect(influenceOf(browMesh, "eyebrows-left-up")).toBe(0.6 * outerUp);
      } else {
        expect(eyebrow).toBeUndefined();
      }
    });

    it(`3. speaking an open viseme opens mouth-open, then releases to 0 in neutral (${layoutName})`, () => {
      const { slot, body, teeth, scene, camera, bridge } = patientSetup(pediatric);
      const ctx = context([slot]);
      speak(slot, 1000, 1000, "open");
      runPatientFrames(ctx, bridge, scene, camera, 1000, 30);
      expect(influenceOf(body, "mouth-open")).toBeGreaterThan(0.25);
      expect(influenceOf(body, "mouth-open")).toBeLessThanOrEqual(0.3);
      runPatientFrames(ctx, bridge, scene, camera, 1000 + 30 * STEP_MS, 180);
      expect(slot.activeSpeech).toBeUndefined();
      expect(influenceOf(body, "mouth-open")).toBe(0);
      expect(influenceOf(teeth, "viseme_aa")).toBe(0);
    });

    it(`5. blink reaches > 0.9 closure on body and lashes and returns below 0.001 (${layoutName})`, () => {
      const { slot, body, eyelash, scene, camera, bridge } = patientSetup(pediatric);
      const ctx = context([slot]);
      let peakBody = 0;
      let peakLash = 0;
      let peakFrame = -1;
      let settled = false;
      for (let frame = 0; frame < 2400; frame += 1) {
        patientStep(ctx, bridge, scene, camera, frame * STEP_MS, "patient");
        const bodyClosure = influenceOf(body, "eye-left-closure");
        const lashClosure = influenceOf(eyelash, "eye-left-closure");
        peakBody = Math.max(peakBody, bodyClosure);
        peakLash = Math.max(peakLash, lashClosure);
        if (peakFrame < 0 && peakBody > 0.9 && peakLash > 0.9) {
          peakFrame = frame;
        }
        if (peakFrame >= 0 && frame > peakFrame && bodyClosure < 0.001 && lashClosure < 0.001) {
          settled = true;
          break;
        }
      }
      expect(peakBody).toBeGreaterThan(0.9);
      expect(peakLash).toBeGreaterThan(0.9);
      expect(settled).toBe(true);
    });

    it(`9. gnmAttach=Patient (case-insensitive) selects the transfer (${layoutName})`, () => {
      const s = patientSetup(pediatric, "?gnmExpressionMode=1&gnmAttach=Patient");
      const ctx = context([s.slot]);
      runPatientFrames(ctx, s.bridge, s.scene, s.camera, 0, 5);
      expect(s.loadHead).not.toHaveBeenCalled();
      expect(patientDebug()).toMatchObject({ active: true, mode: "anny-transfer", patientActorId: "patient" });
      expect(influenceOf(s.body, "eyebrows-left-down")).toBe(0);
      expect(s.scene.userData["openClinXrGnmExpression"]).toMatchObject({ attachTarget: "patient-anny-transfer" });
    });

    it(`10. camera mode leaves this layout's MPFB2 influences unwritten and mounts the head on the camera (${layoutName})`, async () => {
      const layout = patientLayoutActor("patient", pediatric);
      const headMesh = gnmMesh(0);
      const headScene = new Group();
      headScene.add(headMesh);
      const loadHead = vi.fn(async () => ({ scene: headScene, parser: { json: {} } }));
      const scene = new Scene();
      const camera = new PerspectiveCamera(55);
      const bridge = createGnmExpressionBridge({ search: "?gnmExpressionMode=1", loadHead });
      bridge.update({ slots: [layout.slot], patientActorId: "patient", scene, camera, nowMs: 0, deltaSeconds: 1 / 60 });
      await flushLoad();
      bridge.update({ slots: [layout.slot], patientActorId: "patient", scene, camera, nowMs: STEP_MS, deltaSeconds: 1 / 60 });
      expect(allInfluences(layout.meshes).every((value) => value === SENTINEL)).toBe(true);
      const head = camera.getObjectByName("openclinxr.gnm-head");
      expect(head).toBeDefined();
      expect(head?.parent).toBe(camera);
      expect(head?.position.toArray()).toEqual([0, 0, -0.5]);
      expect(head?.userData["gnmAttachMode"]).toBe("camera");
      expect(scene.userData["openClinXrGnmExpression"]).toMatchObject({ attachTarget: "camera" });
      expect(patientDebug()).toBeUndefined();
    });
  }

  it("4. smoothing moves by 1-exp(-dt/0.05) of target on the first frame and does not depend on mesh count", () => {
    const dt = 1 / 60;
    const alpha = 1 - Math.exp(-dt / 0.05);
    // Pain preset (mouthOpen 0.34, browConcern 0.86, cheekTension 0.72) through
    // the resolver: brow_lower = 0.04 + 0.72*0.86, eyes_close = 0.02 + 0.45*0.72 + 0.15*0.86,
    // then the transfer gains 0.6 (brow) and 0.45 (closure).
    const targetBrowLower = 0.04 + 0.72 * 0.86;
    const targetEyesClose = 0.02 + 0.45 * 0.72 + 0.15 * 0.86;
    const browValues: number[] = [];
    for (const pediatric of [false, true] as const) {
      const s = patientSetup(pediatric);
      s.slot.emotionExpression.targetEmotion = "pain";
      s.slot.emotionExpression.weights = expressionWeightsForEmotion("pain");
      s.bridge.update({ slots: [s.slot], patientActorId: "patient", scene: s.scene, camera: s.camera, nowMs: 0, deltaSeconds: dt });
      const brow = influenceOf(s.body, "eyebrows-left-down");
      expect(brow, pediatric ? "pediatric" : "adult").toBeCloseTo(alpha * 0.6 * targetBrowLower, 12);
      expect(influenceOf(s.eyelash, "eye-left-closure")).toBeCloseTo(alpha * 0.45 * targetEyesClose, 12);
      if (s.eyebrow) {
        expect(influenceOf(s.eyebrow, "eyebrows-left-down")).toBeCloseTo(alpha * 0.6 * targetBrowLower, 12);
      }
      browValues.push(brow);
    }
    expect(browValues[0]).toBe(browValues[1]);
  });

  it("6. the nurse slot is never written; missing/mismatched patientActorId writes nothing; a late patient slot is driven", () => {
    const nurseSentinel = (meshes: readonly Mesh[]): boolean =>
      allInfluences(meshes).every((value) => value === SENTINEL);

    const patient = patientLayoutActor("patient", false);
    const nurse = patientLayoutActor("nurse", false);
    const scene = new Scene();
    const camera = new PerspectiveCamera(55);
    const loadHead = vi.fn(async () => ({ scene: new Group(), parser: { json: {} } }));
    const bridge = createGnmExpressionBridge({ search: "?gnmExpressionMode=1&gnmAttach=patient", loadHead });
    speak(nurse.slot, 1000);
    nurse.slot.root.userData["openClinXrRuntimeExpressionCue"] = {
      currentViseme: "open",
      expressionWeights: { mouthOpen: 0.9, browConcern: 0, cheekTension: 0 },
    };
    for (let frame = 0; frame < 5; frame += 1) {
      bridge.update({ slots: [nurse.slot, patient.slot], patientActorId: "patient", scene, camera, nowMs: frame * STEP_MS, deltaSeconds: 1 / 60 });
    }
    expect(nurseSentinel(nurse.meshes)).toBe(true);
    expect(influenceOf(patient.body, "mouth-open")).toBe(0);
    expect(loadHead).not.toHaveBeenCalled();

    const missingScenario = (patientActorId: string | null | undefined, includePatient: boolean) => {
      const p = patientLayoutActor("patient", false);
      const n = patientLayoutActor("nurse", false);
      const sc = new Scene();
      const cam = new PerspectiveCamera(55);
      const b = createGnmExpressionBridge({ search: "?gnmExpressionMode=1&gnmAttach=patient" });
      const slots = includePatient ? [n.slot, p.slot] : [n.slot];
      expect(() => {
        for (let frame = 0; frame < 3; frame += 1) {
          b.update({ slots, patientActorId, scene: sc, camera: cam, nowMs: frame * STEP_MS, deltaSeconds: 1 / 60 });
        }
      }).not.toThrow();
      expect(nurseSentinel(n.meshes)).toBe(true);
      if (includePatient) {
        expect(nurseSentinel(p.meshes)).toBe(true);
      }
      return { patient: p, nurse: n, scene: sc, camera: cam, bridge: b };
    };

    missingScenario(undefined, true);
    missingScenario(null, true);
    missingScenario("", true);
    missingScenario("someone-else", true);
    const late = missingScenario("patient", false);
    for (let frame = 0; frame < 5; frame += 1) {
      late.bridge.update({
        slots: [late.nurse.slot, late.patient.slot],
        patientActorId: "patient",
        scene: late.scene,
        camera: late.camera,
        nowMs: frame * STEP_MS,
        deltaSeconds: 1 / 60,
      });
    }
    expect(influenceOf(late.patient.body, "mouth-open")).toBe(0);
    expect(nurseSentinel(late.nurse.meshes)).toBe(true);
  });

  it("7. patient meshes are cached: one traverse over many updates, one more after a direct child is added", () => {
    const s = patientSetup(false);
    const traverseSpy = vi.spyOn(s.root, "traverse");
    for (let frame = 0; frame < 10; frame += 1) {
      s.bridge.update({ slots: [s.slot], patientActorId: "patient", scene: s.scene, camera: s.camera, nowMs: frame * STEP_MS, deltaSeconds: 1 / 60 });
    }
    expect(traverseSpy).toHaveBeenCalledTimes(1);
    const extra = morphMesh(EYELASH_TARGETS);
    extra.name = "extra-lash";
    s.root.add(extra);
    for (let frame = 10; frame < 15; frame += 1) {
      s.bridge.update({ slots: [s.slot], patientActorId: "patient", scene: s.scene, camera: s.camera, nowMs: frame * STEP_MS, deltaSeconds: 1 / 60 });
    }
    expect(traverseSpy).toHaveBeenCalledTimes(2);
    expect(influenceOf(extra, "eye-left-closure")).toBe(0);
    expect(patientDebug()?.meshCount).toBe(4);
  });

  it("8. debug property has exact fields and counts in patient mode and is absent in camera mode", () => {
    for (const pediatric of [false, true] as const) {
      const s = patientSetup(pediatric);
      const result = s.bridge.update({ slots: [s.slot], patientActorId: "patient", scene: s.scene, camera: s.camera, nowMs: 0, deltaSeconds: 1 / 60 });
      // Adult: body 30 mapped targets minus viseme_aa (mouth-open wins the jaw)
      // = 29, eyelash 2, teeth 1 (viseme_aa) = 32. Pediatric adds eyebrow 8 = 40.
      expect(result).toEqual({
        enabled: true,
        appliedMeshes: pediatric ? 4 : 3,
        appliedTargets: pediatric ? 40 : 32,
        headLoaded: false,
        cue: null,
      });
      expect(patientDebug()).toEqual({
        active: true,
        mode: "anny-transfer",
        patientActorId: "patient",
        meshCount: pediatric ? 4 : 3,
        appliedCount: pediatric ? 40 : 32,
        nonZeroCount: 0,
        maxWeight: 0,
        lastGnmWeights: Object.fromEntries(GNM16.map((name) => [name, 0])),
      });
      expect(s.scene.userData["openClinXrGnmExpression"]).toEqual({
        headLoaded: false,
        cue: null,
        appliedMeshes: pediatric ? 4 : 3,
        appliedTargets: pediatric ? 40 : 32,
        attachTarget: "patient-anny-transfer",
      });
      // The published weights are a copy: mutating them cannot alter bridge state.
      patientDebug()!.lastGnmWeights["brow_lower"] = 999;
      s.bridge.update({ slots: [s.slot], patientActorId: "patient", scene: s.scene, camera: s.camera, nowMs: STEP_MS, deltaSeconds: 1 / 60 });
      expect(patientDebug()?.lastGnmWeights["brow_lower"]).toBe(0);

      deletePatientDebug();
      const cameraBridge = createGnmExpressionBridge({ search: "?gnmExpressionMode=1" });
      cameraBridge.update({ slots: [s.slot], patientActorId: "patient", scene: s.scene, camera: s.camera, nowMs: 2 * STEP_MS, deltaSeconds: 1 / 60 });
      expect(patientDebug()).toBeUndefined();
    }
  });

  it("8. disabled with ?gnmAttach=patient alone leaves influences and traverse untouched and never calls loadHead", () => {
    for (const pediatric of [false, true] as const) {
      deletePatientDebug();
      const layout = patientLayoutActor("patient", pediatric);
      const loadHead = vi.fn(async () => ({ scene: new Group(), parser: { json: {} } }));
      const bridge = createGnmExpressionBridge({ search: "?gnmAttach=patient", loadHead });
      const traverseSpy = vi.spyOn(layout.root, "traverse");
      const result = bridge.update({
        slots: [layout.slot],
        patientActorId: "patient",
        scene: new Scene(),
        camera: new PerspectiveCamera(55),
        nowMs: 0,
        deltaSeconds: 1 / 60,
      });
      expect(result).toEqual({ enabled: false, appliedMeshes: 0, appliedTargets: 0, headLoaded: false, cue: null });
      expect(loadHead).not.toHaveBeenCalled();
      expect(traverseSpy).not.toHaveBeenCalled();
      expect(allInfluences(layout.meshes).every((value) => value === SENTINEL)).toBe(true);
      expect(patientDebug()).toBeUndefined();
    }
  });

  it("zero meshes: no smoothing state is created, so a later mesh starts with no pre-ramp", () => {
    const { slot, root } = actor("patient", []);
    slot.emotionExpression.targetEmotion = "pain";
    slot.emotionExpression.weights = expressionWeightsForEmotion("pain");
    const scene = new Scene();
    const camera = new PerspectiveCamera(55);
    const bridge = createGnmExpressionBridge({ search: "?gnmExpressionMode=1&gnmAttach=patient" });
    for (let frame = 0; frame < 30; frame += 1) {
      bridge.update({
        slots: [slot],
        patientActorId: "patient",
        scene,
        camera,
        nowMs: frame * STEP_MS,
        deltaSeconds: 1 / 60,
      });
      expect(patientDebug()?.active, `frame ${frame}`).toBe(false);
      expect(patientDebug()?.meshCount).toBe(0);
      expect(patientDebug()?.appliedCount).toBe(0);
      expect(patientDebug()?.lastGnmWeights).toEqual({});
    }
    const body = morphMesh(BODY_TARGETS);
    body.name = "body";
    root.add(body);
    bridge.update({
      slots: [slot],
      patientActorId: "patient",
      scene,
      camera,
      nowMs: 30 * STEP_MS,
      deltaSeconds: 1 / 60,
    });
    expect(patientDebug()?.active).toBe(true);
    const alpha = 1 - Math.exp(-(1 / 60) / 0.05);
    expect(influenceOf(body, "eyebrows-left-down")).toBeCloseTo(alpha * 0.6 * (0.04 + 0.72 * 0.86), 12);
  });

  it("missing patient slot reports active false and meshCount 0", () => {
    const nurse = patientLayoutActor("nurse", false);
    const scene = new Scene();
    const camera = new PerspectiveCamera(55);
    const bridge = createGnmExpressionBridge({ search: "?gnmExpressionMode=1&gnmAttach=patient" });
    bridge.update({
      slots: [nurse.slot],
      patientActorId: "patient",
      scene,
      camera,
      nowMs: 0,
      deltaSeconds: 1 / 60,
    });
    expect(patientDebug()?.active).toBe(false);
    expect(patientDebug()?.meshCount).toBe(0);
  });

  it("a patient slot whose root is null does not throw and reports active false", () => {
    const { slot } = actor("patient", []);
    slot.root = null as unknown as typeof slot.root;
    const scene = new Scene();
    const camera = new PerspectiveCamera(55);
    const bridge = createGnmExpressionBridge({ search: "?gnmExpressionMode=1&gnmAttach=patient" });
    expect(() => {
      bridge.update({
        slots: [slot],
        patientActorId: "patient",
        scene,
        camera,
        nowMs: 0,
        deltaSeconds: 1 / 60,
      });
    }).not.toThrow();
    expect(patientDebug()?.active).toBe(false);
    expect(patientDebug()?.meshCount).toBe(0);
  });
});
