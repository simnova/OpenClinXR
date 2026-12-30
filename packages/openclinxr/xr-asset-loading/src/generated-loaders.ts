/**
 * Generated humanoid / equipment / environment GLB loaders — extracted from
 * apps/ui-xr/src/main.ts (shrink-only SIZE_FREEZE). GLTFLoader callbacks stay in
 * the package; app state reads go through ctx. No mutable module state.
 */
import { type ActorPosture, resolveActorPosture } from "@openclinxr/asset-registry/actor-posture";
import { recordSceneAssetStatus, runtimeAssetAffordanceCueIds } from "@openclinxr/xr-capture-evidence";
import { applyGeneratedHumanoidRoleSpecificPosture } from "@openclinxr/xr-locomotion";
import {
  applyRealGarmentEvidenceSurfaces,
  assertHumanoidRootUpright,
  builtBundlePlay,
  sleeveDeformCueForAssetPath,
} from "@openclinxr/xr-scene";
import { createSkinShadeGLTFLoader } from "@openclinxr/xr-scene/skin-shade-loader";
import { caseHairPigmentForActor, loadStrandHair } from "@openclinxr/xr-scene/strand-hair";
import { AnimationClip, BoxGeometry, type Camera, type Group, Mesh, MeshStandardMaterial, SphereGeometry } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { type LoadSceneSlotOptions, stampEquipmentSlotIdentity } from "./equipment-slot-identity.js";
import { registerGeneratedHumanoidAnimation } from "./humanoid-animation.js";
import {
  resolveBodyLodInitialLoad,
  spawnDistanceToSlotHeadM,
  tryResolveBodyLodInitialLoadSync,
  type BodyLodInitialLoad,
  type BodyLodTierIndex,
} from "@xr-asset-loading-lib/body-lod";
import { rebindHeadLockedTeeth } from "@xr-asset-loading-lib/lod-swap";
import { upgradeHumanoidSkinToHighTier } from "@xr-asset-loading-lib/skin-high";

export { rebindHeadLockedTeeth };

import { addGeneratedHumanoidRuntimeCues } from "./generated-humanoid-runtime-cues.js";
import { addRoleSpecificHumanoidVisuals } from "./role-visuals.js";
import type { AssetLoadingContext, HumanoidSourceComparator } from "./types.js";
import { runtimeHumanoidVariantAssetPath } from "./variant-paths.js";
import { keepPosedPersonDrawn } from "@xr-asset-loading-lib/keep-posed";

/** Minimal GLTF shape the humanoid compose path reads (scene graph + clip list). */
type LoadedHumanoidGltf = { scene: Group; animations: unknown[] };

export type LoadHumanoidOptions = {
  assetPath: string;
  assetId: string;
  objectName: string;
  actorId: string;
  roleTintColor: number;
  verticalOffsetMeters: number;
  posture?: ActorPosture | undefined;
  /** F4: built-bundle LOD catalog + hair slots for this actor (absent = shipped paths). */
  builtBundle?: {
    lodCatalogUrl?: string | undefined;
    hairIndexUrl?: string | undefined;
    hairGroomUrl?: string | undefined;
    /** PHY9: settled resting-pose JSON slot for this actor (absent = typed pose rules). */
    restingPoseUrl?: string | undefined;
    /** Manifest of the built person's own 4K skin pack. */
    skinHighUrl?: string | undefined;
  } | undefined;
};

function readSelectedHumanoidSourceComparator(search: string): HumanoidSourceComparator {
  const selected = new URLSearchParams(search).get("humanoidSourceComparator")?.trim();
  return selected === "mpfb_ob_patient" || selected === "reom_local_fitted_garment_patient" || selected === "peds_anny_mpfb2_eye_rig_patient" || selected === "peds_anny_school_age_mpfb2_eye_patient" || selected === "peds_anny_comfy_masked_skin" || selected === "peds_anny_real_garment_patient" || selected === "peds_anny_real_garment_parent" || selected === "peds_anny_real_garment_nurse" || selected === "ed_anny_real_garment_patient" ? selected : null;
}

export function selectedHumanoidSourceComparator(): HumanoidSourceComparator {
  return readSelectedHumanoidSourceComparator(window.location.search);
}

export function comparatorCaptureSubjectActorId(ctx: AssetLoadingContext): string {
  const comparator = ctx.selectedHumanoidSourceComparator();
  if (comparator === "peds_anny_real_garment_parent") return ctx.runtimeFamilyActorId();
  if (comparator === "peds_anny_real_garment_nurse") return ctx.runtimeClinicalTeamActorId();
  return ctx.runtimePatientActorId();
}

export function frameComparatorCaptureOnNamedActor(
  ctx: AssetLoadingContext,
  actorId: string,
  humanoid: Group,
  modelAssetId: string,
): void {
  const comparator = ctx.selectedHumanoidSourceComparator();
  const namedActorId = comparator === "peds_anny_real_garment_parent"
    ? ctx.runtimeFamilyActorId()
    : comparator === "peds_anny_real_garment_nurse"
      ? ctx.runtimeClinicalTeamActorId()
      : null;
  ctx.frameCaptureOnNamedActor({
    actorId,
    humanoid,
    modelAssetId,
    comparator,
    namedActorId,
    cleanCapture: ctx.shouldUseCleanSourceComparatorCapture(),
  });
}

/** The person stays hidden until the pose file answers, so the wait is bounded. */
const RESTING_POSE_TIMEOUT_MS = 10_000;

export function loadGeneratedHumanoidIntoActorSlot(
  ctx: AssetLoadingContext,
  actorSlot: Group,
  options: LoadHumanoidOptions,
): void {
  // PHY9: fetch the settled resting pose alongside the GLB; the compose below
  // awaits it so typed pose writers never run for an actor that carries one.
  // A failed or late fetch is no pose (typed rules then behave exactly as before).
  const restingPosePromise: Promise<unknown> | undefined = options.builtBundle?.restingPoseUrl !== undefined && typeof fetch === "function"
    ? fetch(options.builtBundle.restingPoseUrl, { cache: "no-store", signal: AbortSignal.timeout(RESTING_POSE_TIMEOUT_MS) })
      .then((response) => (response.ok ? response.json() as Promise<unknown> : undefined))
      .catch(() => undefined)
    : undefined;
  const primitiveFallbackChildren = [...actorSlot.children];
  for (const child of primitiveFallbackChildren) {
    child.visible = false;
  }
  // st-vitlearn: humanoid slot uses the shared skin-shade loader factory (equipment/env stay bare).
  const humanoidLoader = createSkinShadeGLTFLoader();
  const actorSpecificAssetPath = runtimeHumanoidVariantAssetPath(ctx, options.actorId, options.assetPath);
  const humanoidSourceProvenance = ctx.sourceProvenanceForPath(actorSpecificAssetPath);
  recordSceneAssetStatus({
    assetId: options.assetId,
    assetPath: actorSpecificAssetPath,
    sceneObjectName: options.objectName,
    status: "pending",
    fallbackActive: false,
    ...(humanoidSourceProvenance ? { humanoidSourceProvenance } : {}),
  });
  // #83: never default missing slotKind to primary_patient — that seated every telehealth actor.
  const resolveSlotPosture = () => {
    const slotKind = actorSlot.userData["openClinXrSlotKind"];
    return options.posture
      ?? resolveActorPosture({
        scenarioId: ctx.selectedScenarioId(),
        environmentId: ctx.activeEnvironmentId(),
        slotKind: typeof slotKind === "string" && slotKind.length > 0 ? slotKind : "unknown_slot",
      });
  };
  // Every compose step below runs unchanged on a tier root: the tier GLBs share mesh names,
  // armature layout, and clip names with the full asset, so rebind/upright/posture/morph/animation
  // binding sees the same contract. Identity (status/provenance/userData asset path) stays the full path.
  const onHumanoidLoaded = async (gltf: LoadedHumanoidGltf, tier: BodyLodTierIndex) => {
      const restingPoseRaw = restingPosePromise !== undefined ? await restingPosePromise : undefined;
      const humanoid = gltf.scene;
      rebindHeadLockedTeeth(humanoid);
      try { assertHumanoidRootUpright(humanoid); } catch (guardError) {
        // #67: refuse #58-class non-identity armature root before the figure is shown.
        console.error("[ui-xr] humanoid load refused by upright guard", actorSpecificAssetPath, guardError);
        recordSceneAssetStatus({ assetId: options.assetId, assetPath: actorSpecificAssetPath, sceneObjectName: options.objectName, status: "failed", fallbackActive: true, ...(humanoidSourceProvenance ? { humanoidSourceProvenance } : {}) });
        for (const child of primitiveFallbackChildren) child.visible = true;
        return;
      }
      // #187: compose failures after a successful fetch must not leave a silent pending+primitive slot.
      try {
      humanoid.name = options.objectName;
      // #72 floor-standing zeros ED offsets; #105 elevated+scale re-solves so feet land near floor.
      const effectiveVerticalOffset = ctx.resolveEffectiveVerticalOffset({
        slotLocalY: actorSlot.position.y,
        verticalOffsetMeters: options.verticalOffsetMeters,
        slotScaleY: actorSlot.scale.y,
      });
      humanoid.position.set(0, effectiveVerticalOffset, 0);
      (humanoid.userData as Record<string, unknown>)["openClinXrEffectiveVerticalOffsetMeters"] = effectiveVerticalOffset;
      (humanoid.userData as Record<string, unknown>)["openClinXrRequestedVerticalOffsetMeters"] = options.verticalOffsetMeters;
      humanoid.rotation.y = 0;
      humanoid.scale.set(1, 1, 1);
      const slotUserData = actorSlot.userData as Record<string, unknown>;
      const posture = resolveSlotPosture();
      (humanoid.userData as Record<string, unknown>)["openClinXrActorId"] = options.actorId;
      (humanoid.userData as Record<string, unknown>)["openClinXrAssetPath"] = actorSpecificAssetPath;
      if (options.builtBundle?.lodCatalogUrl !== undefined) {
        (humanoid.userData as Record<string, unknown>)["openClinXrBodyLodCatalogUrl"] = options.builtBundle.lodCatalogUrl;
      }
      // PHY9: the settled pose rides the humanoid root; xr-pose parses/validates
      // it and the loop applies it as rest. A file of another kind is not stamped,
      // so the typed rules below still place the person.
      const hasRestingPose = typeof restingPoseRaw === "object" && restingPoseRaw !== null
        && (restingPoseRaw as { schema?: unknown }).schema === "openclinxr.settled-pose.v1";
      if (hasRestingPose) {
        (humanoid.userData as Record<string, unknown>)["openClinXrRestingPose"] = restingPoseRaw;
        (humanoid.userData as Record<string, unknown>)["openClinXrRestingPoseUrl"] = options.builtBundle?.restingPoseUrl;
      }
      (humanoid.userData as Record<string, unknown>)["openClinXrBodyLodInitialTier"] = tier;
      slotUserData["openClinXrActorPosture"] = posture;
      slotUserData["openClinXrActorId"] = options.actorId;
      // #219: body-param library figures need flipped upper_arm Z hang (hm08 rest sense ≠ Anny).
      // Tag before clinical idle so load + frame-loop apply the library hang map.
      if (/body-param-.*-library\.glb/i.test(actorSpecificAssetPath)) {
        (humanoid.userData as Record<string, unknown>)["openClinXrHumanoidRail"] = "library";
        slotUserData["openClinXrHumanoidRail"] = "library";
      }
      if (!hasRestingPose && posture === "supine") ctx.applySupine(humanoid);
      else if (!hasRestingPose) ctx.applyPosture(humanoid, posture);
      ctx.morphTargetsNeutralized(humanoid);
      const humanoidSourceComparator = ctx.selectedHumanoidSourceComparator();
      const isRealGarmentPrimaryActor =
        ((humanoidSourceComparator === "peds_anny_real_garment_patient" || humanoidSourceComparator === "ed_anny_real_garment_patient") && options.actorId === ctx.runtimePatientActorId())
        || (humanoidSourceComparator === "peds_anny_real_garment_parent" && (options.actorId === ctx.runtimePatientActorId() || options.actorId === ctx.runtimeFamilyActorId()))
        || (humanoidSourceComparator === "peds_anny_real_garment_nurse" && (options.actorId === ctx.runtimePatientActorId() || options.actorId === ctx.runtimeClinicalTeamActorId()));
      const cleanSourceComparatorCapture = ctx.shouldUseCleanSourceComparatorCapture() && humanoidSourceComparator !== null && (
        options.actorId === ctx.runtimePatientActorId()
        || (humanoidSourceComparator === "peds_anny_real_garment_parent" && options.actorId === ctx.runtimeFamilyActorId())
        || (humanoidSourceComparator === "peds_anny_real_garment_nurse" && options.actorId === ctx.runtimeClinicalTeamActorId())
      );
      if (cleanSourceComparatorCapture) {
        actorSlot.traverse((object) => {
          if (object === actorSlot) return;
          object.visible = false;
          (object.userData as Record<string, unknown>)["openClinXrComparatorVisibilityPolicy"] = "hidden_preload_primitive_and_runtime_scaffolding_for_clean_source_capture";
        });
      }
      if (humanoidSourceComparator === "mpfb_ob_patient" && options.actorId === ctx.runtimePatientActorId()) {
        humanoid.position.y += 0.32;
        humanoid.scale.set(0.92, 0.92, 0.92);
        (humanoid.userData as Record<string, unknown>)["openClinXrHumanoidComparatorTransform"] =
          "mpfb_ob_patient_source_alignment_for_webxr_visual_comparison_only";
      }
      if (humanoidSourceComparator === "reom_local_fitted_garment_patient" && options.actorId === ctx.runtimePatientActorId()) {
        humanoid.position.y += 0.2;
        humanoid.rotation.y = 0;
        humanoid.scale.set(1.04, 1.04, 1.04);
        (humanoid.userData as Record<string, unknown>)["openClinXrHumanoidComparatorTransform"] =
          `${humanoidSourceComparator}_source_alignment_for_webxr_visual_comparison_only_target_facing`;
      }
      if (
        (humanoidSourceComparator === "peds_anny_real_garment_patient"
          || humanoidSourceComparator === "ed_anny_real_garment_patient"
          || humanoidSourceComparator === "peds_anny_real_garment_parent"
          || humanoidSourceComparator === "peds_anny_real_garment_nurse")
        && isRealGarmentPrimaryActor
      ) {
        const taggedGarment = applyRealGarmentEvidenceSurfaces(humanoid, humanoidSourceComparator);
        (humanoid.userData as Record<string, unknown>)["openClinXrRealGarmentTopology"] = "embedded_from_phenotype_garmentLayers";
        const promotionByComparator: Record<string, string> = {
          peds_anny_real_garment_patient: "promotionStatus_realismGrade_realGarmentRegionFromPhenotype_notEvidenceFor_in_runtime_evidence_for_peds_real_garment",
          peds_anny_real_garment_parent: "promotionStatus_realismGrade_realGarmentRegionFromPhenotype_notEvidenceFor_in_runtime_evidence_for_peds_parent_real_garment",
          peds_anny_real_garment_nurse: "promotionStatus_realismGrade_realGarmentRegionFromPhenotype_notEvidenceFor_in_runtime_evidence_for_peds_nurse_real_garment",
          ed_anny_real_garment_patient: "promotionStatus_realismGrade_realGarmentRegionFromPhenotype_notEvidenceFor_in_runtime_evidence_for_ed_gown_geo_reorchestrate",
        };
        (humanoid.userData as Record<string, unknown>)["openClinXrPromotionFlow"] =
          promotionByComparator[humanoidSourceComparator]
          ?? "promotionStatus_realismGrade_realGarmentRegionFromPhenotype_notEvidenceFor_in_runtime_evidence_for_ed_gown_geo_reorchestrate";
        // Seed MouthGaze garmentGeometry on primary load (not gated on patient-speech timing).
        if (
          taggedGarment
          && ctx.isRealGarmentSleeveDeformCapture()
          && options.actorId === ctx.runtimePatientActorId()
        ) {
          // #314: derive source/cue from the ACTUAL loaded asset (actorSpecificAssetPath)
          // rather than the comparator — the parent/nurse comparators cast the patient
          // primary to the child (peds_patient_child.glb), so a comparator-keyed cue
          // would label the child's exam tshirt with the parent cardigan's provenance.
          const garmentSource = actorSpecificAssetPath;
          const sleeveDeformCue = sleeveDeformCueForAssetPath(actorSpecificAssetPath, humanoidSourceComparator);
          ctx.seedMouthGazeGarmentGeometry({
            comparator: humanoidSourceComparator,
            actorId: options.actorId,
            garmentName: taggedGarment.name || "real_garment_mesh",
            garmentVisible: taggedGarment.visible,
            garmentSource,
            sleeveDeformCue,
          });
        }
      }
      if (!cleanSourceComparatorCapture) {
        ctx.tintSceneMaterials(humanoid, options.roleTintColor, options.actorId);
      } else {
        (humanoid.userData as Record<string, unknown>)["openClinXrSourceComparatorMaterialPolicy"] =
          "source_materials_preserved_for_clean_comparator_capture_no_runtime_tint";
      }
      (humanoid.userData as Record<string, unknown>)["openClinXrClinicalIdlePoseClipPresent"] = ctx.clinicalIdleClipPresent(gltf.animations);
      // #153: skip standing clinical idle / role posture on supine — they overwrite the
      // recumbent limb map at load (frame loop already guards; load path did not).
      if (!cleanSourceComparatorCapture && posture !== "supine" && !hasRestingPose) {
        ctx.applyClinicalIdle(humanoid);
        applyGeneratedHumanoidRoleSpecificPosture(ctx.rolePostureContext(), humanoid, options.actorId);
      } else if (!cleanSourceComparatorCapture && hasRestingPose) {
        (humanoid.userData as Record<string, unknown>)["openClinXrRestingPoseLoadPosturePolicy"] =
          "clinical_idle_and_role_posture_skipped_settled_pose_is_rest";
      } else if (cleanSourceComparatorCapture) {
        (humanoid.userData as Record<string, unknown>)["openClinXrSourceComparatorPosturePolicy"] =
          "source_pose_preserved_for_clean_comparator_capture_no_runtime_posture_override";
      } else {
        (humanoid.userData as Record<string, unknown>)["openClinXrSupineLoadPosturePolicy"] =
          "clinical_idle_and_role_posture_skipped_for_supine_recumbent_map";
      }
      if (cleanSourceComparatorCapture) {
        (humanoid.userData as Record<string, unknown>)["openClinXrRoleSpecificVisualsPolicy"] = "skipped_for_clean_source_comparator_capture";
        ctx.suppressOverlaysForComparator(humanoid);
        humanoid.traverse((object) => {
          if (object instanceof Mesh) {
            object.frustumCulled = false;
            (object.userData as Record<string, unknown>)["openClinXrComparatorCullingPolicy"] =
              "frustum_culling_disabled_for_clean_source_comparator_capture_after_skinned_mesh_bounds_hid_body";
          }
        });
      } else {
        addRoleSpecificHumanoidVisuals(ctx, humanoid, options.actorId);
      }
      if (!cleanSourceComparatorCapture && ctx.scenarioId() === 'ob_headache_preeclampsia_triage_v1') {
        const role = (ctx.runtimeActorRole(options.actorId) ?? '').toLowerCase();
        if (role.includes('patient')) ctx.applyRoleWardrobeCue(humanoid, 'patient');
        else if (role.includes('nurse') || role.includes('clinical') || role.includes('consultant') || role.includes('therapist')) ctx.applyRoleWardrobeCue(humanoid, 'clinical');
        else if (role.includes('family') || role.includes('spouse') || role.includes('parent')) ctx.applyRoleWardrobeCue(humanoid, 'family');
      }
      (humanoid.userData as Record<string, unknown>)["openClinXrAffordances"] = ["dialogue_target", "clinical_observation_target"];
      const { mouthCue, gazeCue, eyeFocusCue, expressionCue } = addGeneratedHumanoidRuntimeCues(ctx, humanoid, {
        assetId: options.assetId,
        objectName: options.objectName,
        actorId: options.actorId,
        roleTintColor: options.roleTintColor,
        cleanSourceComparatorCapture,
      });
      keepPosedPersonDrawn(humanoid);
      actorSlot.add(humanoid);
      if (!cleanSourceComparatorCapture) {
        // A26 S3: case pigment belongs to the case actor, resolved from the
        // selected scenario record; geometry attachment stays asset-indexed.
        // F4: a built-bundle actor's hair comes from its bundle slots only —
        // the shipped strand-hair index is never consulted for it.
        if (options.builtBundle?.hairIndexUrl !== undefined && options.builtBundle.hairGroomUrl !== undefined) {
          void builtBundlePlay.loadHair(humanoid, {
            actorId: options.actorId,
            pigment: caseHairPigmentForActor(ctx.scenarioForId(ctx.selectedScenarioId()), options.actorId),
            indexUrl: options.builtBundle.hairIndexUrl,
            groomUrl: options.builtBundle.hairGroomUrl,
          }).then((ok) => {
            const failed = (humanoid.userData as Record<string, unknown>)["bundleStrandHairFailed"];
            if (!ok && failed !== undefined) {
              ctx.onBuiltBundleAssetFailed?.({ kind: "hair", actorId: options.actorId, detail: String(failed) });
            }
          });
        } else {
          void loadStrandHair(humanoid, actorSpecificAssetPath, {
            actorId: options.actorId,
            pigment: caseHairPigmentForActor(ctx.scenarioForId(ctx.selectedScenarioId()), options.actorId),
          });
        }
      }
      // #315: after the named actor loads, frame the comparator capture on IT (not the
      // patient at the origin) via the proven fit-to-bounds solve, and record the target.
      frameComparatorCaptureOnNamedActor(ctx, options.actorId, humanoid, options.assetId);
      if (ctx.isCaptureShadowPath(ctx.selectedCaptureMode())) ctx.markActorCastShadow(humanoid);
      // Deterministic ED-bay-visible capture: a debug scene graph readback so the
      // capture script can verify camera pose without traversing live objects.
      if (ctx.isEdBayVisibleComparatorCapture()) {
        ctx.recordEdBayCameraPose();
      }
      if (ctx.isMouthGazePoseReviewCaptureMode()) {
        // #315 follow-up: the review subject is the comparator's NAMED actor — family for
        // _parent, clinical for _nurse, patient for the patient comparators. This block
        // previously hard-hid every non-patient slot, which re-hid the named parent/nurse
        // slots after the slot-visibility change and blanked the frame (7,479-byte PNG).
        const subjectForReview = comparatorCaptureSubjectActorId(ctx);
        if (options.actorId !== subjectForReview) {
          actorSlot.visible = false;
          slotUserData["openClinXrCaptureVisibilityPolicy"] = "hide_non_named_subject_actors_for_primary_humanoid_mouth_gaze_pose_review";
        }
      }
      const roleAnimationClipNames = ctx.roleClipNames(options.actorId);
      const gazeProbeAnimationClipNames = ctx.gazeProbeClipNames(gltf.animations);
      const activeRoleAnimationClipName = gltf.animations.find((clip: unknown): clip is AnimationClip =>
        clip instanceof AnimationClip && roleAnimationClipNames.includes(clip.name),
      )?.name ?? null;
      const activeGazeProbeAnimationClipName = gltf.animations.find((clip: unknown): clip is AnimationClip =>
        clip instanceof AnimationClip && gazeProbeAnimationClipNames.includes(clip.name),
      )?.name ?? null;
      registerGeneratedHumanoidAnimation(ctx, {
        assetId: options.assetId,
        actorId: options.actorId,
        actorSlot,
        humanoid,
        mouthCue,
        gazeCue,
        eyeFocusCue,
        expressionCue,
        animationClips: gltf.animations,
        roleAnimationClipNames,
        gazeProbeAnimationClipNames,
        playbackEnabled: !cleanSourceComparatorCapture || ctx.isRealGarmentSleeveDeformCapture(),
        fixedSourcePoseSampleSeconds: cleanSourceComparatorCapture && !ctx.isRealGarmentSleeveDeformCapture() ? 0.18 : null,
      });
      recordSceneAssetStatus({
        assetId: options.assetId,
        assetPath: actorSpecificAssetPath,
        sceneObjectName: options.objectName,
        status: "loaded",
        fallbackActive: false,
        affordanceCueIds: runtimeAssetAffordanceCueIds(options.assetId, [
          "dialogue_target",
          "clinical_observation_target",
          "generated_humanoid_hair_clothing_eye_detail_cue",
          "phoneme_viseme_dialogue_cue",
          "dialogue_gaze_target_cue",
          "dialogue_eye_focus_target_cue",
          "scenario_emotion_expression_cue",
          "visible_runtime_mouth_shape_cue",
          "visible_runtime_eye_focus_cue",
          "visible_runtime_eyebrow_jaw_cheek_cue",
          "face_lip_eye_rig_contract_cue",
          "ragdoll_collision_proxy_cue",
          "physician_interaction_target_cue",
          ...(((humanoid.userData as Record<string, unknown>)["openClinXrClinicalIdlePoseClipPresent"]) ? ["authored_clinical_idle_pose_clip_cue"] : []),
        ]),
        animationPlayback: cleanSourceComparatorCapture
          ? "source_comparator_fixed_pose_sampled"
          : gltf.animations.length > 0
            ? roleAnimationClipNames.length > 0
              ? "gltf_role_animation_clip_playing"
              : "gltf_animation_clips_playing"
            : "procedural_dialogue_expression_gaze_fallback",
        roleAnimationClipNames,
        activeRoleAnimationClipName,
        gazeProbeAnimationClipNames,
        activeGazeProbeAnimationClipName,
        gazeProbePlayback: cleanSourceComparatorCapture ? "not_applicable" : activeGazeProbeAnimationClipName ? "gltf_gaze_probe_clip_playing" : "gaze_probe_clip_missing",
        ...(humanoidSourceProvenance ? { humanoidSourceProvenance } : {}),
      });
      ctx.recordBootPhase("generated_humanoid_asset_loaded");
      void upgradeHumanoidSkinToHighTier({ humanoid, assetPath: actorSpecificAssetPath, actorId: options.actorId, packManifestUrl: options.builtBundle?.skinHighUrl });
      } catch (composeError) {
        // Loud-and-degrade (#187): keep the session up, restore the primitive, surface the cause.
        console.error("[ui-xr] humanoid compose failed after GLB load", actorSpecificAssetPath, composeError);
        for (const child of primitiveFallbackChildren) child.visible = true;
        recordSceneAssetStatus({
          assetId: options.assetId,
          assetPath: actorSpecificAssetPath,
          sceneObjectName: options.objectName,
          status: "failed",
          fallbackActive: true,
          ...(humanoidSourceProvenance ? { humanoidSourceProvenance } : {}),
        });
        ctx.recordBootPhase("generated_humanoid_asset_compose_failed", composeError);
      }
    };
  const onHumanoidLoadFailed = (error: unknown) => {
      // #187: loader path was silent vs upright-guard console.error — loud-and-degrade both paths.
      console.error("[ui-xr] humanoid GLB load failed", actorSpecificAssetPath, error);
      for (const child of primitiveFallbackChildren) {
        child.visible = true;
      }
      applyGeneratedHumanoidRoleSpecificPosture(ctx.rolePostureContext(), actorSlot, options.actorId);
      addRoleSpecificHumanoidVisuals(ctx, actorSlot, options.actorId, "primitive_fallback");
      (actorSlot.userData as Record<string, unknown>)["openClinXrGeneratedHumanoidFallbackPolicy"] =
        "primitive_actor_restored_when_generated_humanoid_asset_unavailable_to_avoid_empty_encounter_scene";
      recordSceneAssetStatus({
        assetId: options.assetId,
        assetPath: actorSpecificAssetPath,
        sceneObjectName: options.objectName,
        status: "failed",
        fallbackActive: true,
        ...(humanoidSourceProvenance ? { humanoidSourceProvenance } : {}),
        affordanceCueIds: runtimeAssetAffordanceCueIds(options.assetId, [
          "primitive_actor_restored_after_generated_humanoid_load_failed",
          "case_definition_driven_role_pose_applied_to_fallback_actor",
        ]),
      });
      ctx.recordBootPhase("generated_humanoid_asset_load_failed", error);
    };
  // LOD-by-distance: the learner camera pose (apps/ui-xr/src/main.ts) and the actor slot poses
  // (xr-station-room actor-staging) are both final here, so a catalog stem loads only the tier
  // matching the spawn distance instead of the full GLB. Scene-asset status keeps reporting the
  // full asset path, and the LOD runtime seeds from openClinXrBodyLodInitialTier.
  const spawnCamera = (typeof window !== "undefined"
    ? (window as unknown as { __openClinXrGazeCamera?: Camera }).__openClinXrGazeCamera
    : undefined) ?? null;
  const spawnDistanceM = (() => {
    try {
      return spawnDistanceToSlotHeadM(actorSlot, spawnCamera);
    } catch {
      return null;
    }
  })();
  const lodSearch = typeof window !== "undefined" ? window.location.search : "";
  const lodInitialInput = { assetPath: actorSpecificAssetPath, distanceM: spawnDistanceM, search: lodSearch };
  const startInitialLoad = (initial: BodyLodInitialLoad) => {
    humanoidLoader.load(
      initial.url,
      (gltf) => onHumanoidLoaded(gltf, initial.tier),
      undefined,
      (error) => {
        if (initial.tier !== 0 && initial.url !== actorSpecificAssetPath) {
          // Tier bytes missing: one retry of the full GLB before the primitive-fallback path.
          humanoidLoader.load(
            actorSpecificAssetPath,
            (gltf) => onHumanoidLoaded(gltf, 0),
            undefined,
            (retryError) => onHumanoidLoadFailed(retryError),
          );
          return;
        }
        onHumanoidLoadFailed(error);
      },
    );
  };
  // Provably-full cases keep the historical synchronous loader call (same mock/timing contract);
  // only a possible tier load awaits the catalog fetch.
  const syncInitial = tryResolveBodyLodInitialLoadSync(lodInitialInput);
  if (syncInitial) {
    startInitialLoad(syncInitial);
    return;
  }
  // A supine actor's contact solve reads body vertices; only the approach tier keeps full's (see maxInitialTier).
  void resolveBodyLodInitialLoad({
    ...lodInitialInput,
    ...(resolveSlotPosture() === "supine" ? { maxInitialTier: 1 as const } : {}),
  }).catch((): BodyLodInitialLoad => ({ url: actorSpecificAssetPath, tier: 0 })).then(startInitialLoad);
}

export function loadGeneratedEquipmentIntoSceneSlot(
  ctx: AssetLoadingContext,
  sceneSlot: Group,
  options: LoadSceneSlotOptions,
): void {
  const primitiveFallbackChildren = [...sceneSlot.children];
  const primitiveFallbackVisible = ctx.shouldShowPrimitiveFallbacks();
  ctx.registerEquipmentSlot(options.assetId, sceneSlot);
  stampEquipmentSlotIdentity(sceneSlot, options);
  ctx.addPediatricEquipmentCues(sceneSlot, options.assetId);
  for (const child of primitiveFallbackChildren) {
    child.visible = primitiveFallbackVisible;
    if (!primitiveFallbackVisible) {
      (child.userData as Record<string, unknown>)["openClinXrDynamicScenePolicy"] = "hidden_in_generated_encounter_scene_unless_fallback_debug_capture";
    }
  }
  const equipmentLoader = new GLTFLoader();
  recordSceneAssetStatus({
    assetId: options.assetId,
    assetPath: options.assetPath,
    sceneObjectName: options.objectName,
    status: "pending",
    fallbackActive: primitiveFallbackVisible,
  });
  equipmentLoader.load(
    options.assetPath,
    (gltf) => {
      const equipment = gltf.scene;
      equipment.name = options.objectName;
      (equipment.userData as Record<string, unknown>)["openClinXrAffordances"] = ["selectable_equipment_reference", "clinical_workflow_cue"];
      if (ctx.shouldSuppressEquipmentModel(options.assetId, options.assetPath)) {
        recordSceneAssetStatus({
          assetId: options.assetId,
          assetPath: options.assetPath,
          sceneObjectName: options.objectName,
          status: "loaded",
          fallbackActive: true,
          affordanceCueIds: runtimeAssetAffordanceCueIds(options.assetId, [
            "case_definition_equipment_loaded_from_runtime_bundle",
            "mismatched_placeholder_equipment_glb_suppressed",
            "semantic_pediatric_equipment_cues_visible",
          ]),
          animationPlayback: "not_applicable",
        });
        ctx.recordBootPhase("generated_equipment_placeholder_suppressed");
        return;
      }
      for (const child of primitiveFallbackChildren) {
        child.visible = false;
      }
      sceneSlot.add(ctx.normalizeEquipmentMount(equipment, sceneSlot));
      equipment.add(ctx.affordanceMarker(`${options.objectName}:equipment_reference`, 0x35d39b));
      (sceneSlot.userData as Record<string, unknown>)["openClinXrEquipmentSource"] = "gltf";
      if (ctx.environmentStatePresent()) {
        ctx.applyEquipmentTraceVisuals();
      }
      ctx.refreshEquipmentMountEvidence();
      recordSceneAssetStatus({
        assetId: options.assetId,
        assetPath: options.assetPath,
        sceneObjectName: options.objectName,
        status: "loaded",
        fallbackActive: false,
        affordanceCueIds: runtimeAssetAffordanceCueIds(options.assetId, [
          "selectable_equipment_reference",
          "clinical_workflow_cue",
        ]),
        animationPlayback: "not_applicable",
      });
      ctx.recordBootPhase("generated_equipment_asset_loaded");
    },
    undefined,
    (error) => {
      const isBundleEquipment = options.assetPath.includes("/built-bundle/");
      for (const child of primitiveFallbackChildren) {
        // Bundle equipment never falls back to a stand-in (P1 point 5).
        child.visible = isBundleEquipment ? false : primitiveFallbackVisible;
      }
      if (isBundleEquipment) {
        ctx.onBuiltBundleAssetFailed?.({
          kind: "equipment",
          equipmentId: options.assetId,
          detail: error instanceof Error ? error.message : String(error),
        });
      }
      recordSceneAssetStatus({
        assetId: options.assetId,
        assetPath: options.assetPath,
        sceneObjectName: options.objectName,
        status: "failed",
        fallbackActive: isBundleEquipment ? false : primitiveFallbackVisible,
      });
      ctx.recordBootPhase("generated_equipment_asset_load_failed", error);
    },
  );
}

export function loadGeneratedEnvironmentIntoSceneSlot(
  ctx: AssetLoadingContext,
  sceneSlot: Group,
  options: LoadSceneSlotOptions,
): void {
  const environmentLoader = new GLTFLoader();
  recordSceneAssetStatus({
    assetId: options.assetId,
    assetPath: options.assetPath,
    sceneObjectName: options.objectName,
    status: "pending",
    fallbackActive: false,
  });
  environmentLoader.load(
    options.assetPath,
    (gltf) => {
      const environment = gltf.scene;
      environment.name = options.objectName;
      (environment.userData as Record<string, unknown>)["openClinXrAffordances"] = ["room_boundary_reference", "spatial_orientation_cue"];
      Object.assign(environment.userData, ctx.prepareEnvironmentShell(environment)); // #97 axis+bed
      environment.add(ctx.affordanceMarker(`${options.objectName}:room_boundary`, 0xf4d35e));
      sceneSlot.add(environment);
      recordSceneAssetStatus({
        assetId: options.assetId,
        assetPath: options.assetPath,
        sceneObjectName: options.objectName,
        status: "loaded",
        fallbackActive: false,
        affordanceCueIds: runtimeAssetAffordanceCueIds(options.assetId, [
          "room_boundary_reference",
          "spatial_orientation_cue",
        ]),
        animationPlayback: "not_applicable",
      });
      ctx.recordBootPhase("generated_environment_asset_loaded");
    },
    undefined,
    (error) => {
      recordSceneAssetStatus({
        assetId: options.assetId,
        assetPath: options.assetPath,
        sceneObjectName: options.objectName,
        status: "failed",
        fallbackActive: false,
      });
      ctx.recordBootPhase("generated_environment_asset_load_failed", error);
    },
  );
}

export function addHumanoidSourceComparatorFaceReviewCues(ctx: AssetLoadingContext, humanoid: Group): void {
  const eyeMaterial = new MeshStandardMaterial({ color: 0x111827, roughness: 0.48 });
  const lipMaterial = new MeshStandardMaterial({ color: 0x7f1d1d, roughness: 0.56 });
  for (const z of [-0.36, 0.36]) {
    const leftEye = new Mesh(new SphereGeometry(0.018, 16, 8), eyeMaterial.clone());
    leftEye.name = `${ctx.sceneObjectPrefix()}.charmorph-comparator-left-eye-visible-review-cue`;
    leftEye.position.set(-0.035, 1.58, z);
    humanoid.add(leftEye);
    const rightEye = new Mesh(new SphereGeometry(0.018, 16, 8), eyeMaterial.clone());
    rightEye.name = `${ctx.sceneObjectPrefix()}.charmorph-comparator-right-eye-visible-review-cue`;
    rightEye.position.set(0.035, 1.58, z);
    humanoid.add(rightEye);
    const mouth = new Mesh(new BoxGeometry(0.085, 0.018, 0.012), lipMaterial.clone());
    mouth.name = `${ctx.sceneObjectPrefix()}.charmorph-comparator-mouth-viseme-visible-review-cue`;
    mouth.position.set(0, 1.535, z);
    humanoid.add(mouth);
  }
  (humanoid.userData as Record<string, unknown>)["openClinXrHumanoidComparatorFaceReviewCue"] =
    "visible_eye_mouth_cues_for_webxr_adversarial_screenshot_review_only";
}
