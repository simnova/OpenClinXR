import { BoxGeometry, Group, Line, Mesh, MeshBasicMaterial, PerspectiveCamera, type PointLight, Scene } from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createGnmExpressionBridge, type GnmExpressionBridgeOptions } from "@openclinxr/xr-dialogue/package-viseme";
import {
  createHumanoidEmotionExpressionState,
  startHumanoidEmotionTransition,
  updateGeneratedHumanoidAnimations,
  type GeneratedHumanoidAnimationSlot,
  type HumanoidAnimationRuntimeContext,
} from "@openclinxr/xr-humanoid-animation";

/**
 * Mode gating and head behaviour for ?gnmExpressionMode=1, driven through the
 * REAL animation loop (which writes the slot cues) followed by the bridge
 * update. Adapter-level resolver/apply contracts live in xr-dialogue's own
 * gnm-expression-runtime.test.ts; this file proves the app-level mode wiring.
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

function influenceOf(mesh: Mesh, name: string): number {
  return mesh.morphTargetInfluences![mesh.morphTargetDictionary![name]!]!;
}

function actor(actorId: string, meshes: Mesh[] = []) {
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

function runFrames(ctx: HumanoidAnimationRuntimeContext, bridge: Bridge, scene: Scene, camera: PerspectiveCamera, fromMs: number, frames: number, deltaSeconds = 1 / 60) {
  const stepMs = deltaSeconds * 1000;
  let result = step(ctx, bridge, scene, camera, fromMs, deltaSeconds);
  for (let i = 1; i < frames; i += 1) {
    result = step(ctx, bridge, scene, camera, fromMs + i * stepMs, deltaSeconds);
  }
  return result;
}

function speak(slot: GeneratedHumanoidAnimationSlot, nowMs: number, durationMs = 4000): void {
  slot.activeSpeech = {
    actorId: slot.actorId,
    assetId: slot.assetId,
    gazeTargetKind: "learner_camera",
    gazeTargetActorId: null,
    text: "hello",
    emotion: slot.emotionExpression.targetEmotion,
    emotionContext: { emotion: slot.emotionExpression.targetEmotion, source: "plan_missing", baselineMood: [], cueIds: [] },
    phonemeSequence: ["h", "eh"],
    visemeSequence: ["open"],
    startedAtMs: nowMs,
    durationMs,
  };
}

async function flushLoad(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await Promise.resolve();
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("mode gating (parsed once at creation)", () => {
  it("stays off for absent/non-1 search values and never calls the loader", () => {
    for (const search of [undefined, "", "?gnmExpressionMode=0", "?gnmExpressionMode=true", "?other=1"]) {
      const mesh = gnmMesh();
      const { slot } = actor("patient", [mesh]);
      const ctx = context([slot]);
      const scene = new Scene();
      const camera = new PerspectiveCamera(55);
      const loadHead = vi.fn(async () => ({ scene: new Group(), parser: { json: {} } }));
      const bridge = createGnmExpressionBridge({ search, loadHead });
      speak(slot, 1000);
      const result = runFrames(ctx, bridge, scene, camera, 1000, 10);
      expect(result.enabled, String(search)).toBe(false);
      expect(loadHead, String(search)).not.toHaveBeenCalled();
      expect(influenceOf(mesh, "jaw_drop"), String(search)).toBe(SENTINEL);
    }
  });

  it("opts in via enabled, ?gnmExpressionMode=1, and both env spellings", () => {
    const variants: GnmExpressionBridgeOptions[] = [
      { enabled: true },
      { search: "?gnmExpressionMode=1" },
      { search: "?foo=2&gnmExpressionMode=1&bar=3" },
      { env: { OPENCLINXR_GNM_EXPRESSION_MODE: "1" } },
      { env: { OPENCLINXR_GNM_EXPRESSIONS: "1" } },
    ];
    for (const options of variants) {
      const mesh = gnmMesh(0);
      const { slot } = actor("patient", [mesh]);
      const ctx = context([slot]);
      const scene = new Scene();
      const camera = new PerspectiveCamera(55);
      const bridge = createGnmExpressionBridge(options);
      speak(slot, 1000);
      const result = runFrames(ctx, bridge, scene, camera, 1000, 30);
      expect(result.enabled, JSON.stringify(options)).toBe(true);
      expect(influenceOf(mesh, "jaw_drop"), JSON.stringify(options)).toBeGreaterThan(0.08);
      expect(influenceOf(mesh, "jaw_drop"), JSON.stringify(options)).toBeLessThanOrEqual(0.3);
      expect(influenceOf(mesh, "tongueOut"), JSON.stringify(options)).toBe(0);
    }
  });

  it("gnmCue without gnmExpressionMode=1 does nothing (no loader, no warning, no write)", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const mesh = gnmMesh();
    const { slot } = actor("patient", [mesh]);
    const ctx = context([slot]);
    const scene = new Scene();
    const camera = new PerspectiveCamera(55);
    const loadHead = vi.fn(async () => ({ scene: new Group(), parser: { json: {} } }));
    const bridge = createGnmExpressionBridge({ search: "?gnmCue=speaking", loadHead });
    speak(slot, 1000);
    const result = runFrames(ctx, bridge, scene, camera, 1000, 10);
    expect(result).toMatchObject({ enabled: false, cue: null });
    expect(loadHead).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    expect(influenceOf(mesh, "jaw_drop")).toBe(SENTINEL);
  });

  it("an unknown gnmCue warns once at creation, is ignored, and the live path still runs", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const mesh = gnmMesh(0);
    const { slot } = actor("patient", [mesh]);
    const ctx = context([slot]);
    const scene = new Scene();
    const camera = new PerspectiveCamera(55);
    const bridge = createGnmExpressionBridge({ search: "?gnmExpressionMode=1&gnmCue=bogus" });
    expect(warn.mock.calls.map(([m]) => String(m)).filter((m) => m.includes("unknown gnmCue"))).toHaveLength(1);
    speak(slot, 1000);
    const result = runFrames(ctx, bridge, scene, camera, 1000, 30);
    expect(result.cue).toBeNull();
    expect(scene.userData["openClinXrGnmExpression"]).toMatchObject({ cue: null });
    expect(influenceOf(mesh, "jaw_drop")).toBeGreaterThan(0.08);
    expect(influenceOf(mesh, "jaw_drop")).toBeLessThanOrEqual(0.3);
  });
});

describe("head mounting and following", () => {
  function headSetup(headMesh: Mesh) {
    const headScene = new Group();
    headScene.add(headMesh);
    const loadHead = vi.fn(async () => ({ scene: headScene, parser: { json: {} } }));
    const scene = new Scene();
    const camera = new PerspectiveCamera(55);
    return { loadHead, scene, camera };
  }

  it("mounts named on the camera at 0.5 m, 1:1, centred, loads once, and adds no scene light", async () => {
    const headMesh = gnmMesh(0);
    const { loadHead, scene, camera } = headSetup(headMesh);
    const bridge = createGnmExpressionBridge({ search: "?gnmExpressionMode=1", loadHead });
    for (let frame = 0; frame < 5; frame += 1) {
      bridge.update({ slots: [], scene, camera, nowMs: frame * STEP_MS, deltaSeconds: 1 / 60 });
    }
    await flushLoad();
    bridge.update({ slots: [], scene, camera, nowMs: 5 * STEP_MS, deltaSeconds: 1 / 60 });
    expect(loadHead).toHaveBeenCalledTimes(1);
    const head = camera.getObjectByName("openclinxr.gnm-head");
    expect(head).toBeDefined();
    expect(head?.parent).toBe(camera);
    expect(head?.position.toArray()).toEqual([0, 0, -0.5]);
    expect(head?.scale.toArray()).toEqual([1, 1, 1]);
    const inner = head?.children[0];
    expect(inner?.position.toArray()).toEqual([0, -0.2365, -0.0275]);
    expect(inner?.scale.toArray()).toEqual([1, 1, 1]);
    expect(headMesh.frustumCulled).toBe(false);
    // The only light belongs to the head group; nothing was added to the scene itself.
    expect(scene.children).toHaveLength(0);
    const lights: PointLight[] = [];
    scene.traverse((object) => {
      if ((object as PointLight).isPointLight) lights.push(object as PointLight);
    });
    // The head is on the camera, not the scene, so scene lights stay untouched.
    expect(lights).toHaveLength(0);
    const headLight = head?.getObjectByName("openclinxr.gnm-head-key-light") as PointLight | undefined;
    expect(headLight?.distance).toBeLessThanOrEqual(2);
  });

  it("follows the speaking slot, otherwise the first slot; with no slot it rests at 0", async () => {
    const headMesh = gnmMesh(0);
    const { loadHead, scene, camera } = headSetup(headMesh);
    const first = actor("patient", []);
    const second = actor("nurse", []);
    const ctx = context([first.slot, second.slot]);
    const bridge = createGnmExpressionBridge({ search: "?gnmExpressionMode=1", loadHead });
    // First slot settles into pain while idle.
    startHumanoidEmotionTransition(first.slot, "pain", 0);
    runFrames(ctx, bridge, scene, camera, 0, 90);
    await flushLoad();
    runFrames(ctx, bridge, scene, camera, 90 * STEP_MS, 30);
    expect(influenceOf(headMesh, "brow_lower")).toBeGreaterThan(0.5);
    // Second slot speaks: the head follows the speaker, not the first slot.
    speak(second.slot, 120 * STEP_MS);
    runFrames(ctx, bridge, scene, camera, 120 * STEP_MS, 40);
    expect(influenceOf(headMesh, "jaw_drop")).toBeGreaterThan(0.08);
    // Speech ends and the second slot goes silent with its stale cue poisoned:
    // the head falls back to the first slot's (pain) emotion with a rest viseme.
    second.slot.activeSpeech = undefined;
    runFrames(ctx, bridge, scene, camera, 160 * STEP_MS, 90);
    expect(influenceOf(headMesh, "jaw_drop")).toBeLessThan(0.055);
  });

  it("with no slots at all the head decays to rest 0", async () => {
    const headMesh = gnmMesh();
    const { loadHead, scene, camera } = headSetup(headMesh);
    const bridge = createGnmExpressionBridge({ search: "?gnmExpressionMode=1", loadHead });
    bridge.update({ slots: [], scene, camera, nowMs: 0, deltaSeconds: 1 / 60 });
    await flushLoad();
    for (let frame = 1; frame <= 90; frame += 1) {
      bridge.update({ slots: [], scene, camera, nowMs: frame * STEP_MS, deltaSeconds: 1 / 60 });
    }
    for (const name of GNM16) expect(influenceOf(headMesh, name), name).toBe(0);
  });
});

describe("mesh cache and stale-cue rules", () => {
  it("refreshes a slot's cached meshes when the root's children change", async () => {
    const { slot, root } = actor("patient", []);
    const ctx = context([slot]);
    const scene = new Scene();
    const camera = new PerspectiveCamera(55);
    const headMesh = gnmMesh(0);
    const headScene = new Group();
    headScene.add(headMesh);
    const bridge = createGnmExpressionBridge({
      search: "?gnmExpressionMode=1",
      loadHead: async () => ({ scene: headScene, parser: { json: {} } }),
    });
    speak(slot, 1000);
    runFrames(ctx, bridge, scene, camera, 1000, 10);
    await flushLoad();
    const lateMesh = gnmMesh(0);
    root.add(lateMesh);
    runFrames(ctx, bridge, scene, camera, 1000 + 10 * STEP_MS, 30);
    expect(influenceOf(lateMesh, "jaw_drop")).toBeGreaterThan(0.08);
  });

  it("reads the runtime expression cue only while speaking (stale record ignored when idle)", () => {
    const mesh = gnmMesh(0);
    const { slot } = actor("patient", [mesh]);
    const ctx = context([slot]);
    const scene = new Scene();
    const camera = new PerspectiveCamera(55);
    const bridge = createGnmExpressionBridge({ search: "?gnmExpressionMode=1" });
    speak(slot, 1000, 1000);
    runFrames(ctx, bridge, scene, camera, 1000, 30);
    expect(influenceOf(mesh, "jaw_drop")).toBeGreaterThan(0.08);
    // Speech is over; poison the stale cue the loop no longer writes.
    slot.activeSpeech = undefined;
    slot.root.userData["openClinXrRuntimeExpressionCue"] = {
      currentViseme: "open",
      mouthOpenness: 0.78,
      expressionWeights: { mouthOpen: 0.95, browConcern: 0.95, cheekTension: 0.95 },
    };
    runFrames(ctx, bridge, scene, camera, 1000 + 30 * STEP_MS, 90);
    expect(influenceOf(mesh, "jaw_drop")).toBe(0);
    expect(influenceOf(mesh, "brow_lower")).toBe(0);
  });

  it("smoothing is frame-rate independent: 60 fps and 10 fps settle to the same jaw weight", () => {
    function settledJaw(deltaSeconds: number): number {
      const mesh = gnmMesh(0);
      const { slot } = actor("patient", [mesh]);
      const ctx = context([slot]);
      const scene = new Scene();
      const camera = new PerspectiveCamera(55);
      const bridge = createGnmExpressionBridge({ search: "?gnmExpressionMode=1" });
      speak(slot, 10_000, 60_000);
      const frames = Math.round(0.6 / deltaSeconds);
      runFrames(ctx, bridge, scene, camera, 10_000, frames, deltaSeconds);
      return influenceOf(mesh, "jaw_drop");
    }
    const at60 = settledJaw(1 / 60);
    const at10 = settledJaw(0.1);
    expect(at60).toBeGreaterThan(0.08);
    expect(Math.abs(at60 - at10)).toBeLessThan(0.04);
  });
});
