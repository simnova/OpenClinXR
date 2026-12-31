// ---------------------------------------------------------------------------
// Animation-driven clinical-touch interaction (examinee examines the patient).
// Case-def bodyMechanics.touchResponses -> invisible per-region hit boxes ->
// raycast (pointer + XR ray) -> handleClinicalTouch fires a one-shot response
// clip + emotion transition + reflexive dialogue + durable trace/actor-turn.
// respondToTouch() is the seam where live physics later swaps in behind the
// identical trigger. notEvidenceFor clinical validity / scoring.
// ---------------------------------------------------------------------------
// Extracted from main.ts (#800): the region-target list, config map and raycaster that
// used to be composition-root singletons now live in the createClinicalTouchRuntime
// instance; main.ts passes its live slot/trace/dialogue wiring in as deps.
import { BoxGeometry, Group, LoopOnce, Mesh, MeshBasicMaterial, Raycaster, Vector2, Vector3, type AnimationClip, type AnimationMixer, type PerspectiveCamera, type WebGLRenderer } from "three";
import { responseClipForBodyRegion } from "@openclinxr/scenario-fixtures/scenario-bank";
import type { HumanoidDialogueGazeTarget, HumanoidExpressionEmotion } from "@openclinxr/xr-humanoid-animation";
import type { XrHandGroup } from "@openclinxr/xr-locomotion";
import type { ManualPerformanceTraceLatencyEvidence } from "@openclinxr/xr-runtime-state";
import { playManifestMotionClip } from "./motion-manifest-motion-address.js";

export type ClinicalTouchResponseConfig = {
  region: string;
  responseKind: string;
  forceThreshold: number;
  emotionEventId: string;
  emotion: HumanoidExpressionEmotion;
  responseClip: string;
  dialogueLine: string;
  traceTag: string;
};

export type ClinicalTouchSource = ManualPerformanceTraceLatencyEvidence["source"];
export type ClinicalTouchSlot = { mixer?: AnimationMixer | undefined; responseClips?: AnimationClip[] | undefined; root: Group };
export type ClinicalTouchEvidence = { schemaVersion: "openclinxr.clinical-touch.v1"; actorId: string; region: string; responseKind: string; responseClip: string; clipPlayed: boolean; emotion: HumanoidExpressionEmotion; emotionTransitioned: boolean; dialogueFired: boolean; dialogueLine: string; traceTag: string; traceEventType: string; source: ClinicalTouchSource; atMs: number; notEvidenceFor: string[] };
export type ClinicalTouchRuntimeDeps = {
  sceneObjectPrefix: () => string;
  animationSlotForActor: (actorId: string) => ClinicalTouchSlot | undefined;
  touchResponseClipNamesForActor: (actorId: string) => string[];
  completeTraceAction: (tag: string, source: ClinicalTouchSource, payload: Record<string, unknown>) => void;
  startEmotionTransition: (slot: ClinicalTouchSlot, emotion: HumanoidExpressionEmotion, nowMs: number) => void;
  triggerDialogue: (actorId: string, text: string, gazeTarget: HumanoidDialogueGazeTarget, emotion: HumanoidExpressionEmotion) => void;
  nowMs?: () => number;
  publishRegionsReady?: (evidence: { actorId: string; regions: string[]; count: number }) => void;
  publishTouchEvidence?: (evidence: ClinicalTouchEvidence) => void;
};

// Local-to-humanoid placement for each anatomical region hit box (front = -Z).
const CLINICAL_TOUCH_REGION_LAYOUT: Record<string, { x: number; y: number; z: number; w: number; h: number; d: number }> = {
  chest_R: { x: -0.12, y: 1.28, z: -0.14, w: 0.22, h: 0.24, d: 0.22 },
  chest_L: { x: 0.12, y: 1.28, z: -0.14, w: 0.22, h: 0.24, d: 0.22 },
  abdomen_ruq: { x: -0.11, y: 1.06, z: -0.12, w: 0.2, h: 0.2, d: 0.2 },
  abdomen_rlq: { x: -0.1, y: 0.92, z: -0.12, w: 0.2, h: 0.2, d: 0.2 },
  abdomen_luq: { x: 0.11, y: 1.06, z: -0.12, w: 0.2, h: 0.2, d: 0.2 },
  abdomen_llq: { x: 0.1, y: 0.92, z: -0.12, w: 0.2, h: 0.2, d: 0.2 },
  abdomen_epigastric: { x: 0, y: 1.14, z: -0.12, w: 0.22, h: 0.18, d: 0.2 },
  abdomen_suprapubic: { x: 0, y: 0.86, z: -0.12, w: 0.22, h: 0.18, d: 0.2 },
  neck_anterior: { x: 0, y: 1.5, z: -0.1, w: 0.16, h: 0.14, d: 0.16 },
  neck_posterior: { x: 0, y: 1.5, z: 0.1, w: 0.16, h: 0.14, d: 0.16 },
};
const CLINICAL_TOUCH_REGION_FALLBACK = { x: 0, y: 1.1, z: -0.12, w: 0.24, h: 0.24, d: 0.22 };

export function createClinicalTouchRuntime(deps: ClinicalTouchRuntimeDeps) {
  const regionTargets: Mesh[] = [];
  const configByActorRegion = new Map<string, { actorId: string; config: ClinicalTouchResponseConfig }>();
  const raycaster = new Raycaster();
  const nowMs = deps.nowMs ?? (() => performance.now());

  function registerClinicalTouchRegions(actorId: string, humanoid: Group, responses: ClinicalTouchResponseConfig[]): void {
    if (responses.length === 0) return;
    const group = new Group();
    group.name = `${deps.sceneObjectPrefix()}.clinical-touch-regions.${actorId}`;
    group.userData["openClinXrClinicalTouchRegionHost"] = "examinee_touch_hit_targets_invisible_raycastable";
    for (const cfg of responses) {
      // Touch-response routing: a guarding touch resolves its clip FROM THE REGION, so six distinct
      // regions cannot collapse onto one produced RLQ clip the way shipped rows once did. The row's
      // authored clip is kept for every other response kind.
      const config = cfg.responseKind === "guarding" && cfg.responseClip !== responseClipForBodyRegion(cfg.region)
        ? { ...cfg, responseClip: responseClipForBodyRegion(cfg.region) }
        : cfg;
      const layout = CLINICAL_TOUCH_REGION_LAYOUT[cfg.region] ?? CLINICAL_TOUCH_REGION_FALLBACK;
      const box = new Mesh(
        new BoxGeometry(layout.w, layout.h, layout.d),
        new MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false }),
      );
      box.name = `${deps.sceneObjectPrefix()}.clinical-touch-region.${actorId}.${cfg.region}`;
      box.position.set(layout.x, layout.y, layout.z);
      box.visible = true; // must stay visible to be raycastable; invisible via opacity 0
      box.frustumCulled = false;
      box.userData["openClinXrTouchRegionId"] = cfg.region;
      box.userData["openClinXrTouchRegionActorId"] = actorId;
      box.userData["openClinXrTouchRegionResponseKind"] = cfg.responseKind;
      group.add(box);
      regionTargets.push(box);
      configByActorRegion.set(`${actorId}:${cfg.region}`, { actorId, config });
    }
    humanoid.add(group);
    deps.publishRegionsReady?.({
      actorId,
      regions: responses.map((response) => response.region),
      count: regionTargets.length,
    });
  }

  function resolveClinicalTouchTarget(): { actorId: string; regionId: string } | null {
    if (regionTargets.length === 0) return null;
    const hit = raycaster.intersectObjects(regionTargets, false)[0];
    if (!hit) return null;
    const regionId = hit.object.userData["openClinXrTouchRegionId"] as string | undefined;
    const actorId = hit.object.userData["openClinXrTouchRegionActorId"] as string | undefined;
    if (!regionId || !actorId) return null;
    return { actorId, regionId };
  }

  function tryClinicalTouchFromNdc(
    camera: PerspectiveCamera,
    ndcX: number,
    ndcY: number,
    source: ClinicalTouchSource,
  ): boolean {
    raycaster.setFromCamera(new Vector2(ndcX, ndcY), camera);
    const target = resolveClinicalTouchTarget();
    return target ? handleClinicalTouch(target.actorId, target.regionId, source) : false;
  }

  function tryClinicalTouchFromWorldRay(
    origin: Vector3,
    direction: Vector3,
    source: ClinicalTouchSource,
  ): boolean {
    raycaster.set(origin, direction.clone().normalize());
    const target = resolveClinicalTouchTarget();
    return target ? handleClinicalTouch(target.actorId, target.regionId, source) : false;
  }

  function tryClinicalTouchFromControllerEvent(
    event: { target?: Group; data?: unknown },
    source: ClinicalTouchSource,
  ): boolean {
    const controller = event.target;
    if (!controller) return false;
    controller.updateMatrixWorld(true);
    const origin = new Vector3().setFromMatrixPosition(controller.matrixWorld);
    const direction = new Vector3(0, 0, -1).transformDirection(controller.matrixWorld);
    return tryClinicalTouchFromWorldRay(origin, direction, source);
  }

  /** XR hand pose ray: origin at wrist, direction through index-finger tip. */
  function tryClinicalTouchFromHandPose(
    renderer: WebGLRenderer,
    source: ClinicalTouchSource,
  ): boolean {
    const hand = renderer.xr.getHand(1) as XrHandGroup;
    const wrist = hand?.joints?.["wrist"];
    const indexTip = hand?.joints?.["index-finger-tip"];
    if (!wrist?.visible || !indexTip?.visible) return false;
    wrist.updateWorldMatrix(true, false);
    indexTip.updateWorldMatrix(true, false);
    const origin = new Vector3().setFromMatrixPosition(wrist.matrixWorld);
    const tip = new Vector3().setFromMatrixPosition(indexTip.matrixWorld);
    const direction = tip.sub(origin);
    if (direction.lengthSq() < 1e-8) return false;
    return tryClinicalTouchFromWorldRay(origin, direction.normalize(), source);
  }

  function playOneShotResponseClip(actorId: string, clipName: string): boolean {
    const slot = deps.animationSlotForActor(actorId);
    if (!slot?.mixer || !slot.responseClips) return false;
    const clip = slot.responseClips.find((candidate) => candidate.name === clipName);
    if (!clip) return false;
    const mixer = slot.mixer;
    playManifestMotionClip({ mixer, manifestAddress: { clipId: clipName }, clips: slot.responseClips, overlayRoot: slot.root });
    const action = mixer.existingAction(clip);
    if (!action) return false;
    action.setLoop(LoopOnce, 1);
    action.clampWhenFinished = true;
    action.enabled = true;
    action.setEffectiveWeight(1);

    // Pause looping role/idle actions; a still-playing earlier response stops outright (its finish would restart idle mid-clip).
    const responseClipNames = new Set(deps.touchResponseClipNamesForActor(actorId));
    const idleActions: ReturnType<AnimationMixer["clipAction"]>[] = [];
    for (const other of slot.responseClips) {
      if (other.name === clipName) continue;
      const otherAction = mixer.existingAction(other);
      if (!otherAction?.isRunning()) continue;
      if (responseClipNames.has(other.name)) otherAction.stop();
      else { otherAction.fadeOut(0.1); idleActions.push(otherAction); }
    }

    const onFinished = (event: { action?: ReturnType<AnimationMixer["clipAction"]> }) => {
      if (event.action !== action) return;
      mixer.removeEventListener("finished", onFinished as (e: unknown) => void);
      action.fadeOut(0.12);
      for (const idle of idleActions) {
        if (!idle) continue;
        idle.reset().fadeIn(0.18).play();
      }
    };
    mixer.addEventListener("finished", onFinished as (e: unknown) => void);
    action.play();
    return true;
  }

  // Slice F seam: animation-driven today; a "physics" mode later gates the baked
  // replay (applyPhysicsBoneTransforms) on this hit without changing the caller.
  function respondToTouch(actorId: string, config: ClinicalTouchResponseConfig, mode: "animation" | "physics"): boolean {
    if (mode === "physics") return false;
    return playOneShotResponseClip(actorId, config.responseClip);
  }

  function handleClinicalTouch(
    actorId: string,
    regionId: string,
    source: ClinicalTouchSource,
  ): boolean {
    const entry = configByActorRegion.get(`${actorId}:${regionId}`);
    if (!entry) return false;
    const cfg = entry.config;
    const slot = deps.animationSlotForActor(actorId);
    const now = nowMs();

    const clipPlayed = respondToTouch(actorId, cfg, "animation");
    // Durable multi-region trace + remote actor-turn first (Q4), then the reflexive line wins activeSpeech.
    deps.completeTraceAction(cfg.traceTag, source, {
      clinicalTouch: true,
      actorId,
      region: regionId,
      responseKind: cfg.responseKind,
      dialogueLine: cfg.dialogueLine,
      emotion: cfg.emotion,
      responseClip: cfg.responseClip,
      notEvidenceFor: ["clinical_validity", "exam_equivalence", "scoring", "learner_readiness"],
    });
    if (slot) deps.startEmotionTransition(slot, cfg.emotion, now);
    deps.triggerDialogue(actorId, cfg.dialogueLine, { kind: "learner_camera", actorId: null }, cfg.emotion);

    deps.publishTouchEvidence?.({
      schemaVersion: "openclinxr.clinical-touch.v1",
      actorId,
      region: regionId,
      responseKind: cfg.responseKind,
      responseClip: cfg.responseClip,
      clipPlayed,
      emotion: cfg.emotion,
      emotionTransitioned: Boolean(slot),
      dialogueFired: true,
      dialogueLine: cfg.dialogueLine,
      traceTag: cfg.traceTag,
      traceEventType: `clinical.touch.${cfg.responseKind}`,
      source,
      atMs: Number(now.toFixed(1)),
      notEvidenceFor: ["clinical_validity", "exam_equivalence", "scoring", "learner_readiness"],
    });
    return true;
  }
  return { regionTargets: () => regionTargets, registerClinicalTouchRegions, resolveClinicalTouchTarget, tryClinicalTouchFromNdc, tryClinicalTouchFromWorldRay, tryClinicalTouchFromControllerEvent, tryClinicalTouchFromHandPose, handleClinicalTouch, respondToTouch, playOneShotResponseClip };
}
