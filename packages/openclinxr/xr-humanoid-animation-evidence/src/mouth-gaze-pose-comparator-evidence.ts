/**
 * Mouth/gaze/pose comparator evidence, moved out of
 * `@openclinxr/xr-humanoid-animation` in surface S6. Core reaches this code only
 * through the `HumanoidAnimationObserver.onMouthGazePoseComparator` port; the
 * sample core hands the observer is exactly the argument list this function
 * took in core, so the capture-mode gating, garment tagging and record are
 * unchanged where the composition root wires the observer.
 */
import type {
  GeneratedHumanoidAnimationSlot,
  HumanoidAnimationRuntimeContext,
  HumanoidEmotionExpressionState,
  HumanoidExpressionWeights,
  HumanoidSpeechPlayback,
} from "@openclinxr/xr-humanoid-animation";
import { applyRealGarmentEvidenceSurfaces, sleeveDeformCueForAssetPath } from "@openclinxr/xr-scene";
import { writeMouthGazePoseComparatorEvidence } from "./speech-evidence.js";

export type MouthGazePoseComparatorSample = {
  ctx: HumanoidAnimationRuntimeContext;
  slot: GeneratedHumanoidAnimationSlot;
  speech: HumanoidSpeechPlayback;
  viseme: string;
  openness: number;
  expressionState: HumanoidEmotionExpressionState;
  nowMs: number;
  roundWeights: (weights: HumanoidExpressionWeights) => HumanoidExpressionWeights;
};

export function recordMouthGazePoseComparatorEvidence(sample: MouthGazePoseComparatorSample): void {
  const { ctx, slot, speech, viseme, openness, expressionState, nowMs, roundWeights } = sample;
  if (!ctx.isMouthGazePoseReviewCaptureMode()) {
    return;
  }
  const comparator = ctx.selectedHumanoidSourceComparator();
  const isPedsRealGarmentOrSchoolForEvidence = comparator === "peds_anny_school_age_mpfb2_eye_patient" || comparator === "peds_anny_real_garment_patient" || comparator === "peds_anny_real_garment_parent" || comparator === "peds_anny_real_garment_nurse" || comparator === "ed_anny_real_garment_patient";
  const evidencePrimaryActorId = ctx.runtimePatientActorId();
  if (!isPedsRealGarmentOrSchoolForEvidence || speech.actorId !== evidencePrimaryActorId) {
    return;
  }
  const morphCue = slot.root.userData["openClinXrMorphTargetRuntimeCue"] as {
    appliedTargetCount?: number;
  } | undefined;
  void morphCue;
  const speechEvidence = ctx.currentSpeechEvidence() as unknown as Record<string, unknown> | undefined;
  void speechEvidence;
  let garmentGeometry: {
    name: string;
    visible: boolean;
    source: string;
    hasVisibleVolume: boolean;
    hasSeamFoldHints: boolean;
    sleeveDeform?: string;
  } | null = null;
  if (comparator === "peds_anny_real_garment_patient" || comparator === "ed_anny_real_garment_patient" || comparator === "peds_anny_real_garment_parent" || comparator === "peds_anny_real_garment_nurse") {
    const tagged = applyRealGarmentEvidenceSurfaces(slot.root, comparator);
    if (tagged) {
      const loadedAssetPath = ctx.assetPathForSlot(slot);
      const garmentSource =
        loadedAssetPath
        || (comparator === "ed_anny_real_garment_patient"
          ? "/cagematch/anny-real-garment/current/ed_chest_pain_patient_real_garment.glb"
          : comparator === "peds_anny_real_garment_parent"
            ? "/generated-humanoids/peds_anxious_parent.glb"
            : comparator === "peds_anny_real_garment_nurse"
              ? "/generated-humanoids/peds_nurse_kevin.glb"
              : "/cagematch/anny-real-garment/current/peds_patient_child_real_garment.glb");
      const sleeveDeformCue = sleeveDeformCueForAssetPath(loadedAssetPath, comparator);
      garmentGeometry = {
        name: tagged.name || "real_garment_mesh",
        visible: tagged.visible,
        source: garmentSource,
        hasVisibleVolume: true,
        hasSeamFoldHints: true,
        sleeveDeform: sleeveDeformCue,
      };
    }
  }
  writeMouthGazePoseComparatorEvidence(
    ctx,
    slot,
    speech,
    viseme,
    openness,
    expressionState,
    nowMs,
    garmentGeometry,
    roundWeights,
    ctx.writeComparatorEvidenceRecord,
  );
}
