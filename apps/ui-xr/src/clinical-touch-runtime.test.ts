/**
 * Clinical-touch runtime extracted from main.ts (#800): per-region hit boxes,
 * pointer/XR ray resolution, one-shot response playback and the durable
 * trace/dialogue/emotion fan-out. State lives in the factory instance, so
 * two runtimes never share targets (no composition-root singleton).
 */
import { describe, expect, it, vi } from "vitest";
import {
  AnimationClip,
  AnimationMixer,
  Group,
  Object3D,
  PerspectiveCamera,
  QuaternionKeyframeTrack,
  Vector3,
  type WebGLRenderer,
} from "three";
import {
  createClinicalTouchRuntime,
  type ClinicalTouchEvidence,
  type ClinicalTouchResponseConfig,
  type ClinicalTouchRuntimeDeps,
  type ClinicalTouchSlot,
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
