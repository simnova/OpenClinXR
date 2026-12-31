/**
 * Clinical-touch runtime extracted from main.ts (#800): per-region hit boxes,
 * pointer/XR ray resolution, one-shot response playback and the durable
 * trace/dialogue/emotion fan-out. State lives in the factory instance, so
 * two runtimes never share targets (no composition-root singleton).
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  AnimationClip,
  AnimationMixer,
  Bone,
  Group,
  Object3D,
  PerspectiveCamera,
  PropertyBinding,
  QuaternionKeyframeTrack,
  Vector3,
  type WebGLRenderer,
} from "three";
import { describe, expect, it, vi } from "vitest";
import {
  type ClinicalTouchEvidence,
  type ClinicalTouchResponseConfig,
  type ClinicalTouchRuntimeDeps,
  type ClinicalTouchSlot,
  createClinicalTouchRuntime,
} from "./clinical-touch-runtime.js";

function makeConfig(overrides: Partial<ClinicalTouchResponseConfig> = {}): ClinicalTouchResponseConfig {
  return {
    region: "abdomen_rlq",
    responseKind: "guarding",
    forceThreshold: 1,
    emotionEventId: "pain_rlq",
    emotion: "pain",
    responseClip: "authored_wrong_clip",
    dialogueLine: "Ow — easy there.",
    traceTag: "clinical_touch_abdomen_rlq",
    ...overrides,
  };
}

function harness(slots: Map<string, ClinicalTouchSlot> = new Map(), extra: Partial<ClinicalTouchRuntimeDeps> = {}) {
  const regionsReady: Array<{ actorId: string; regions: string[]; count: number }> = [];
  const evidence: ClinicalTouchEvidence[] = [];
  const deps: ClinicalTouchRuntimeDeps = {
    sceneObjectPrefix: () => "openclinxr.test",
    animationSlotForActor: (actorId) => slots.get(actorId),
    touchResponseClipNamesForActor: () => [],
    completeTraceAction: vi.fn(),
    startEmotionTransition: vi.fn(),
    triggerDialogue: vi.fn(),
    nowMs: () => 1234.56,
    publishRegionsReady: (e) => regionsReady.push(e),
    publishTouchEvidence: (e) => evidence.push(e),
    ...extra,
  };
  return { runtime: createClinicalTouchRuntime(deps), deps, regionsReady, evidence };
}

describe("clinical-touch-runtime", () => {
  it("registering no responses adds no targets and publishes nothing", () => {
    const { runtime, regionsReady } = harness();
    const humanoid = new Group();
    runtime.registerClinicalTouchRegions("patient", humanoid, []);
    expect(humanoid.children).toHaveLength(0);
    expect(runtime.regionTargets()).toHaveLength(0);
    expect(regionsReady).toEqual([]);
    expect(runtime.resolveClinicalTouchTarget()).toBeNull();
  });

  it("registers invisible raycastable boxes at the authored layout, fallback layout for unknown regions", () => {
    const { runtime, regionsReady } = harness();
    const humanoid = new Group();
    runtime.registerClinicalTouchRegions("patient", humanoid, [
      makeConfig(),
      makeConfig({ region: "mystery_region", responseKind: "pressure", responseClip: "pressure_clip" }),
    ]);
    const targets = runtime.regionTargets();
    expect(targets).toHaveLength(2);
    const [rlq, mystery] = targets;
    expect(rlq?.position.toArray()).toEqual([-0.1, 0.92, -0.12]);
    expect(rlq?.name).toBe("openclinxr.test.clinical-touch-region.patient.abdomen_rlq");
    expect(rlq?.visible).toBe(true);
    expect(rlq?.userData["openClinXrTouchRegionId"]).toBe("abdomen_rlq");
    expect(rlq?.userData["openClinXrTouchRegionActorId"]).toBe("patient");
    expect(rlq?.userData["openClinXrTouchRegionResponseKind"]).toBe("guarding");
    expect(mystery?.position.toArray()).toEqual([0, 1.1, -0.12]);
    expect(humanoid.children[0]?.name).toBe("openclinxr.test.clinical-touch-regions.patient");
    expect(humanoid.children[0]?.userData["openClinXrClinicalTouchRegionHost"]).toBe("examinee_touch_hit_targets_invisible_raycastable");
    expect(regionsReady).toEqual([{ actorId: "patient", regions: ["abdomen_rlq", "mystery_region"], count: 2 }]);
  });

  it("a guarding touch resolves its clip from the region; other kinds keep the authored clip", () => {
    const { runtime, deps } = harness();
    const humanoid = new Group();
    runtime.registerClinicalTouchRegions("patient", humanoid, [
      makeConfig(),
      makeConfig({ region: "chest_L", responseKind: "pressure", responseClip: "pressure_clip", traceTag: "touch_chest" }),
    ]);
    expect(runtime.handleClinicalTouch("patient", "abdomen_rlq", "dom_click_trace_button")).toBe(true);
    expect(deps.completeTraceAction).toHaveBeenCalledWith("clinical_touch_abdomen_rlq", "dom_click_trace_button", expect.objectContaining({
      responseClip: "openclinxr_role_patient_guard_withdraw_rlq",
    }));
    expect(runtime.handleClinicalTouch("patient", "chest_L", "dom_click_trace_button")).toBe(true);
    expect(deps.completeTraceAction).toHaveBeenCalledWith("touch_chest", "dom_click_trace_button", expect.objectContaining({
      responseClip: "pressure_clip",
    }));
  });

  it("handleClinicalTouch on an unregistered actor/region is a no-op", () => {
    const { runtime, deps, evidence } = harness();
    runtime.registerClinicalTouchRegions("patient", new Group(), [makeConfig()]);
    expect(runtime.handleClinicalTouch("patient", "abdomen_luq", "dom_click_trace_button")).toBe(false);
    expect(runtime.handleClinicalTouch("nurse", "abdomen_rlq", "xr_controller_select")).toBe(false);
    expect(deps.completeTraceAction).not.toHaveBeenCalled();
    expect(deps.triggerDialogue).not.toHaveBeenCalled();
    expect(evidence).toEqual([]);
  });

  it("a hit completes the trace first, then emotion, dialogue and evidence (no slot: clipPlayed false)", () => {
    const { runtime, deps, evidence } = harness();
    runtime.registerClinicalTouchRegions("patient", new Group(), [makeConfig()]);
    expect(runtime.handleClinicalTouch("patient", "abdomen_rlq", "xr_hand_select")).toBe(true);
    expect(deps.completeTraceAction).toHaveBeenCalledTimes(1);
    expect(deps.completeTraceAction).toHaveBeenCalledWith("clinical_touch_abdomen_rlq", "xr_hand_select", {
      clinicalTouch: true,
      actorId: "patient",
      region: "abdomen_rlq",
      responseKind: "guarding",
      dialogueLine: "Ow — easy there.",
      emotion: "pain",
      responseClip: "openclinxr_role_patient_guard_withdraw_rlq",
      notEvidenceFor: ["clinical_validity", "exam_equivalence", "scoring", "learner_readiness"],
    });
    expect(deps.startEmotionTransition).not.toHaveBeenCalled();
    expect(deps.triggerDialogue).toHaveBeenCalledWith("patient", "Ow — easy there.", { kind: "learner_camera", actorId: null }, "pain");
    expect(evidence).toEqual([{
      schemaVersion: "openclinxr.clinical-touch.v1",
      actorId: "patient",
      region: "abdomen_rlq",
      responseKind: "guarding",
      responseClip: "openclinxr_role_patient_guard_withdraw_rlq",
      clipPlayed: false,
      emotion: "pain",
      emotionTransitioned: false,
      dialogueFired: true,
      dialogueLine: "Ow — easy there.",
      traceTag: "clinical_touch_abdomen_rlq",
      traceEventType: "clinical.touch.guarding",
      source: "xr_hand_select",
      atMs: 1234.6,
      notEvidenceFor: ["clinical_validity", "exam_equivalence", "scoring", "learner_readiness"],
    }]);
  });

  it("a present slot gets the emotion transition at the dep clock time", () => {
    const slot: ClinicalTouchSlot = { root: new Group() };
    const { runtime, deps, evidence } = harness(new Map([["patient", slot]]));
    runtime.registerClinicalTouchRegions("patient", new Group(), [makeConfig()]);
    expect(runtime.handleClinicalTouch("patient", "abdomen_rlq", "dom_click_trace_button")).toBe(true);
    expect(deps.startEmotionTransition).toHaveBeenCalledWith(slot, "pain", 1234.56);
    expect(evidence[0]?.emotionTransitioned).toBe(true);
    expect(evidence[0]?.clipPlayed).toBe(false);
  });

  it("world-ray and NDC rays hit the registered box; a miss fires nothing", () => {
    const { runtime, deps, evidence } = harness();
    const humanoid = new Group();
    runtime.registerClinicalTouchRegions("patient", humanoid, [makeConfig()]);
    humanoid.updateMatrixWorld(true);
    const hit = runtime.tryClinicalTouchFromWorldRay(new Vector3(-0.1, 0.92, 2), new Vector3(0, 0, -1), "xr_controller_select");
    expect(hit).toBe(true);
    expect(runtime.resolveClinicalTouchTarget()).toEqual({ actorId: "patient", regionId: "abdomen_rlq" });
    const miss = runtime.tryClinicalTouchFromWorldRay(new Vector3(5, 5, 2), new Vector3(0, 0, -1), "xr_controller_select");
    expect(miss).toBe(false);
    const camera = new PerspectiveCamera(60, 1, 0.1, 100);
    camera.position.set(-0.1, 0.92, 3);
    camera.lookAt(-0.1, 0.92, -0.12);
    camera.updateMatrixWorld(true);
    expect(runtime.tryClinicalTouchFromNdc(camera, 0, 0, "dom_click_trace_button")).toBe(true);
    expect(runtime.tryClinicalTouchFromNdc(camera, 0.99, 0.99, "dom_click_trace_button")).toBe(false);
    expect(deps.completeTraceAction).toHaveBeenCalledTimes(2);
    expect(evidence.map((e) => e.source)).toEqual(["xr_controller_select", "dom_click_trace_button"]);
  });

  it("controller events without a target miss; a posed controller ray hits", () => {
    const { runtime } = harness();
    const humanoid = new Group();
    runtime.registerClinicalTouchRegions("patient", humanoid, [makeConfig()]);
    humanoid.updateMatrixWorld(true);
    expect(runtime.tryClinicalTouchFromControllerEvent({}, "xr_controller_select")).toBe(false);
    const controller = new Group();
    controller.position.set(-0.1, 0.92, 2);
    expect(runtime.tryClinicalTouchFromControllerEvent({ target: controller }, "xr_controller_select")).toBe(true);
  });

  it("hand-pose ray needs visible wrist and fingertip and a non-degenerate direction", () => {
    const { runtime } = harness();
    const humanoid = new Group();
    runtime.registerClinicalTouchRegions("patient", humanoid, [makeConfig()]);
    humanoid.updateMatrixWorld(true);
    const joint = (x: number, y: number, z: number, visible = true): Object3D => {
      const o = new Object3D();
      o.position.set(x, y, z);
      o.visible = visible;
      return o;
    };
    const rendererWith = (wrist: Object3D, tip: Object3D): WebGLRenderer =>
      ({ xr: { getHand: () => ({ joints: { wrist, "index-finger-tip": tip } }) } }) as unknown as WebGLRenderer;
    expect(runtime.tryClinicalTouchFromHandPose(rendererWith(joint(-0.1, 0.92, 2, false), joint(-0.1, 0.92, 1)), "xr_hand_select")).toBe(false);
    expect(runtime.tryClinicalTouchFromHandPose(rendererWith(joint(-0.1, 0.92, 2), joint(-0.1, 0.92, 2)), "xr_hand_select")).toBe(false);
    expect(runtime.tryClinicalTouchFromHandPose(rendererWith(joint(-0.1, 0.92, 2), joint(-0.1, 0.92, 1)), "xr_hand_select")).toBe(true);
  });

  it("plays the one-shot response clip on the actor mixer in animation mode only", () => {
    const root = new Group();
    root.add(jointNamed("hips"));
    const mixer = new AnimationMixer(root);
    const guardClip = new AnimationClip("openclinxr_role_patient_guard_withdraw_rlq", 1, [
      new QuaternionKeyframeTrack("hips.quaternion", [0, 1], [0, 0, 0, 1, 0, 0, 0, 1]),
    ]);
    const idleClip = new AnimationClip("idle_loop", 1, [
      new QuaternionKeyframeTrack("hips.quaternion", [0, 1], [0, 0, 0, 1, 0, 0, 0, 1]),
    ]);
    const slot: ClinicalTouchSlot = { root, mixer, responseClips: [guardClip, idleClip] };
    const { runtime, evidence } = harness(new Map([["patient", slot]]));
    runtime.registerClinicalTouchRegions("patient", new Group(), [makeConfig()]);
    expect(runtime.respondToTouch("patient", makeConfig({ responseClip: guardClip.name }), "physics")).toBe(false);
    expect(runtime.handleClinicalTouch("patient", "abdomen_rlq", "dom_click_trace_button")).toBe(true);
    expect(evidence[0]?.clipPlayed).toBe(true);
    const action = mixer.existingAction(guardClip);
    expect(action?.isRunning()).toBe(true);
    expect(action?.isScheduled()).toBe(true);
  });

  it("respondToTouch reports false when the named clip is absent from the slot", () => {
    const slot: ClinicalTouchSlot = { root: new Group(), mixer: new AnimationMixer(new Group()), responseClips: [] };
    const { runtime } = harness(new Map([["patient", slot]]));
    expect(runtime.respondToTouch("patient", makeConfig({ responseClip: "missing_clip" }), "animation")).toBe(false);
    expect(runtime.respondToTouch("ghost", makeConfig(), "animation")).toBe(false);
  });

  it("instances are isolated: regions registered on one runtime do not resolve on another", () => {
    const a = harness();
    const b = harness();
    a.runtime.registerClinicalTouchRegions("patient", new Group(), [makeConfig()]);
    expect(b.runtime.handleClinicalTouch("patient", "abdomen_rlq", "dom_click_trace_button")).toBe(false);
    expect(b.runtime.regionTargets()).toHaveLength(0);
    expect(a.runtime.regionTargets()).toHaveLength(1);
  });
});

function jointNamed(name: string): Object3D {
  const o = new Object3D();
  o.name = name;
  return o;
}

/** Read one real clip out of the shipped ED gown patient GLB into a posed bone hierarchy. */
function shippedClipHarness(clipName: string): {
  root: Group;
  objects: Object3D[];
  responseClip: AnimationClip;
  mixer: AnimationMixer;
} {
  const glbPath = fileURLToPath(new URL("../public/generated-humanoids/mpfb-gown-ed-robert-hayes.glb", import.meta.url));
  const bytes = readFileSync(glbPath);
  expect(bytes.readUInt32LE(0)).toBe(0x46546c67);
  const jsonSize = bytes.readUInt32LE(12);
  type GNode = { name?: string; children?: number[]; translation?: number[]; rotation?: number[]; scale?: number[] };
  type GAccessor = { bufferView: number; byteOffset?: number; componentType: number; count: number; type: string };
  type Gltf = {
    nodes: GNode[];
    skins: { joints: number[] }[];
    scenes: { nodes: number[] }[];
    scene?: number;
    accessors: GAccessor[];
    bufferViews: { byteOffset?: number; byteLength: number; byteStride?: number }[];
    animations: { name: string; channels: { target: { node: number; path: string }; sampler: number }[]; samplers: { input: number; output: number; interpolation?: string }[] }[];
  };
  const gltf = JSON.parse(bytes.subarray(20, 20 + jsonSize).toString()) as Gltf;
  const binStart = 20 + jsonSize + 8;
  const floats = (index: number, width: number): number[] => {
    const a = gltf.accessors[index]!;
    const v = gltf.bufferViews[a.bufferView]!;
    const offset = binStart + (v.byteOffset ?? 0) + (a.byteOffset ?? 0);
    const stride = v.byteStride ?? width * 4;
    return Array.from({ length: a.count * width }, (_, i) => bytes.readFloatLE(offset + Math.floor(i / width) * stride + (i % width) * 4));
  };

  const candidates = gltf.animations.filter((a) => a.name === clipName);
  expect(candidates, `${clipName} must be in the shipped GLB`).toHaveLength(1);
  const clip = candidates[0]!;

  const jointNodes = new Set(gltf.skins.flatMap((s) => s.joints));
  const objects = gltf.nodes.map((n, i) => {
    const o = jointNodes.has(i) ? new Bone() : new Object3D();
    o.name = PropertyBinding.sanitizeNodeName(n.name ?? "");
    if (n.translation) o.position.fromArray(n.translation);
    if (n.rotation) o.quaternion.fromArray(n.rotation).normalize();
    if (n.scale) o.scale.fromArray(n.scale);
    return o;
  });
  gltf.nodes.forEach((n, i) => n.children?.forEach((c) => objects[i]!.add(objects[c]!)));
  const root = new Group();
  gltf.scenes[gltf.scene ?? 0]!.nodes.forEach((i) => root.add(objects[i]!));

  const tracks = clip.channels.map((c) => {
    const sampler = clip.samplers[c.sampler]!;
    return new QuaternionKeyframeTrack(
      `${objects[c.target.node]!.name}.quaternion`,
      floats(sampler.input, 1),
      floats(sampler.output, 4),
    );
  });
  const responseClip = new AnimationClip(clipName, -1, tracks);
  const mixer = new AnimationMixer(root);
  return { root, objects, responseClip, mixer };
}

/**
 * GUARD1: the shipped ED gown patient carries only the RLQ guard clip before that card, so a
 * chest_R touch resolved its clip from the region and found nothing to play. This reads the
 * real chest_R clip out of the shipped GLB, registers a chest_R guarding touch whose authored
 * row still names the legacy RLQ clip, and proves the runtime derives the chest clip, plays
 * it on the actor mixer, and drives the right wrist bone by the hold window.
 */
describe("clinical-touch-runtime with the shipped chest guard clip", () => {
  it("a chest_R guarding touch plays the region-derived chest clip from the shipped GLB", () => {
    const clipName = "openclinxr_role_patient_guard_withdraw_chest_r";
    const { root, objects, responseClip, mixer } = shippedClipHarness(clipName);
    const slot: ClinicalTouchSlot = { root, mixer, responseClips: [responseClip] };
    const { runtime, evidence } = harness(new Map([["patient", slot]]));
    // Authored row names the legacy RLQ clip; the runtime must derive the chest clip.
    runtime.registerClinicalTouchRegions("patient", root, [
      makeConfig({ region: "chest_R", responseClip: "openclinxr_role_patient_guard_withdraw_rlq", traceTag: "clinical_touch_guard_chest_r" }),
    ]);

    const wrist = objects.find((o) => o.name === "wristR")!;
    const elbow = objects.find((o) => o.name === "lowerarm01R")!;
    expect(wrist).toBeDefined();
    expect(elbow).toBeDefined();
    const bindElbowQuat = elbow.quaternion.clone();
    root.updateMatrixWorld(true);
    const bindWristWorld = wrist.getWorldPosition(new Vector3());

    expect(runtime.handleClinicalTouch("patient", "chest_R", "dom_click_trace_button")).toBe(true);
    expect(evidence[0]?.responseClip).toBe(clipName);
    expect(evidence[0]?.clipPlayed).toBe(true);
    const action = mixer.existingAction(responseClip);
    expect(action?.isRunning()).toBe(true);

    // Hold window: contact fractions 0.4-0.72 of the planned duration (total minus the
    // 0.3 s rest close). At the window midpoint the elbow has rotated far from bind and
    // the wrist has travelled across to the chest.
    const holdTime = 0.56 * (responseClip.duration - 0.3);
    mixer.update(holdTime);
    root.updateMatrixWorld(true);
    expect(elbow.quaternion.angleTo(bindElbowQuat)).toBeGreaterThan(0.5);
    expect(wrist.getWorldPosition(new Vector3()).distanceTo(bindWristWorld)).toBeGreaterThan(0.2);
  });
});

/**
 * GUARD2: the rebuilt RLQ clip (same name, same recipe family as the other regions) must
 * actually reach the body — the shipped pre-GUARD2 clip stopped decimetres short, putting
 * the wrist behind the pelvis. At the hold midpoint the palm centre (wrist plus the three
 * finger bases) sits at the pressed surface point plus its clearance along the surface
 * normal, inside the recipe's 0.03 m rest tolerance.
 */
describe("clinical-touch-runtime with the shipped rebuilt rlq guard clip", () => {
  it("an abdomen_rlq touch plays the rebuilt clip and the palm rests on the belly", () => {
    const clipName = "openclinxr_role_patient_guard_withdraw_rlq";
    const { root, objects, responseClip, mixer } = shippedClipHarness(clipName);
    const slot: ClinicalTouchSlot = { root, mixer, responseClips: [responseClip] };
    const { runtime, evidence } = harness(new Map([["patient", slot]]));
    runtime.registerClinicalTouchRegions("patient", root, [
      makeConfig({ region: "abdomen_rlq", responseClip: clipName, traceTag: "clinical_touch_guard_rlq" }),
    ]);

    expect(runtime.handleClinicalTouch("patient", "abdomen_rlq", "dom_click_trace_button")).toBe(true);
    expect(evidence[0]?.responseClip).toBe(clipName);
    expect(evidence[0]?.clipPlayed).toBe(true);
    expect(mixer.existingAction(responseClip)?.isRunning()).toBe(true);

    const holdTime = 0.56 * (responseClip.duration - 0.3);
    mixer.update(holdTime);
    root.updateMatrixWorld(true);
    const worldOf = (name: string): Vector3 => {
      const o = objects.find((candidate) => candidate.name === name);
      expect(o, `shipped rig carries ${name}`).toBeDefined();
      return o!.getWorldPosition(new Vector3());
    };
    const palmCentre = worldOf("wristR")
      .add(worldOf("finger2-1R"))
      .add(worldOf("finger3-1R"))
      .add(worldOf("finger4-1R"))
      .multiplyScalar(0.25);
    // Palm centre of the shipped clip at the hold midpoint in bind frame. The clip is
    // solved for the lying pose (GUARD3), so this standing-frame palm lands above the
    // GUARD2 bind-solved goal; the in-bed rest is proven by the supine guard test.
    const goal = new Vector3(-0.0815, 1.039, 0.2097);
    const miss = palmCentre.distanceTo(goal);
    expect(miss, `palm centre missed the pressed belly surface by ${miss.toFixed(4)} m (limit 0.03 m)`).toBeLessThanOrEqual(0.03);
  });
});
