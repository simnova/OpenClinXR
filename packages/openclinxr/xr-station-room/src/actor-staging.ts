/**
 * Station actor-slot staging — extracted from apps/ui-xr/src/main.ts
 * (shrink-only SIZE_FREEZE). Four inlined actor-slot mounts in construction
 * order; keep four separate call sites, do not collapse into a loop.
 *
 * The four blocks look like duplication and are not. Three intentional
 * divergences a unified loop would silently revert:
 * 1. ORDERING (#591): the family slot stamps openClinXrSlotKind /
 *    openClinXrActorPosture / openClinXrActorId BEFORE applyActorFraming runs,
 *    because the framing's seated guard reads them. Patient and clinical stamp
 *    after framing and call no reseat.
 * 2. COMPARATOR VISIBILITY (#315): additional_cast is UNCONDITIONALLY hidden on
 *    cleanHumanoidSourceComparatorCapture; the other three show when they are
 *    the comparator's named subject.
 * 3. PEDIATRIC RESEAT (#591): the seated-parent reframe exists only on the
 *    family slot and reads family placement posture === "seated".
 */

import type {
  EncounterRuntimeActorPlacement,
  EncounterRuntimeAsset,
  LearnerRuntimeAssetBundle,
} from "@openclinxr/asset-registry/runtime-bundles";
import type {
  AssetLoadingContext,
} from "@openclinxr/xr-asset-loading";
import {
  comparatorCaptureSubjectActorId,
  loadGeneratedHumanoidIntoActorSlot,
} from "@openclinxr/xr-asset-loading";
import { publishRuntimeActorSlotAssignmentEvidence } from "@openclinxr/xr-capture-evidence";
import type { RuntimeSlotAssignment } from "@openclinxr/xr-runtime-state";
import {
  additionalCastPlacementFallback,
  iwsdkStationSceneObjects,
} from "@openclinxr/xr-runtime-state";
import { createPrimitiveActorMesh } from "@openclinxr/xr-scene";
import type { Group, Mesh, Scene } from "three";
import { observeMountedSupportInstances } from "./mounted-support-observation.js";
import {
  applyStagedPatientRootTransform,
  consumeAuthoredHeading,
  defaultPatientActorPlacement,
  stampAuthoredFramingIntent,
} from "./runtime-actor-placement.js";

export type StationActorSlotKind = EncounterRuntimeActorPlacement["slotKind"];

/** F4: bundle LOD/hair slots ride the synthesized asset's provenanceRefs. */
function builtBundleOptionsForAsset(asset: EncounterRuntimeAsset) {
  const pick = (prefix: string) =>
    asset.provenanceRefs.find((ref) => ref.startsWith(prefix))?.slice(prefix.length);
  const lodCatalogUrl = pick("built-bundle-lod:");
  const hairIndexUrl = pick("built-bundle-hair-index:");
  const hairGroomUrl = pick("built-bundle-hair-groom:");
  const restingPoseUrl = pick("built-bundle-resting-pose:");
  const skinHighUrl = pick("built-bundle-skin-high:");
  return lodCatalogUrl === undefined && hairIndexUrl === undefined && hairGroomUrl === undefined && restingPoseUrl === undefined && skinHighUrl === undefined
    ? undefined
    : {
        ...(lodCatalogUrl !== undefined ? { lodCatalogUrl } : {}),
        ...(hairIndexUrl !== undefined ? { hairIndexUrl } : {}),
        ...(hairGroomUrl !== undefined ? { hairGroomUrl } : {}),
        ...(restingPoseUrl !== undefined ? { restingPoseUrl } : {}),
        ...(skinHighUrl !== undefined ? { skinHighUrl } : {}),
      };
}

/** Slot-assignment evidence shape mirrored from main.ts window evidence. */
export type StationActorSlotAssignmentEvidence = {
  source: "window.__openClinXrActorSlotAssignment";
  scenarioId: string;
  declaredHumanoidActorIds: string[];
  stagedActorIds: string[];
  notStagedActorIds: { actorId: string; reason: string }[];
  maxVisibleSlots: number;
};

export type StationActorSlotAssignment = StationActorSlotAssignmentEvidence | null | undefined;

export type StationActorStagingContext = {
  encounterBundle: () => LearnerRuntimeAssetBundle;
  slotAssignment: () => RuntimeSlotAssignment;
  assetLoadingContext: () => AssetLoadingContext;
  /**
   * Resolve a placement. `mountedSupportInstanceIds` is what THIS scene actually has mounted,
   * observed immediately below by `observeMountedSupportInstances`, and it is the argument
   * `apps/ui-xr/src/main.ts:840` never supplied — which is why every supine readiness read
   * `not_required` and the substitution refusal was unreachable. It is a third ARGUMENT rather
   * than a fourteenth context field on purpose: this context sits at a frozen field ceiling of 13.
   */
  actorPlacement: (
    actorId: string,
    fallback: EncounterRuntimeActorPlacement,
    mountedSupportInstanceIds: readonly string[],
  ) => EncounterRuntimeActorPlacement;
  actorIdForSlot: (slotKind: StationActorSlotKind) => string;
  humanoidAssetForSlot: (slotKind: StationActorSlotKind) => EncounterRuntimeAsset;
  resolveAssetUrl: (asset: EncounterRuntimeAsset) => string;
  createActorNameplate: (label: string, accent: number) => Mesh;
  applyActorFraming: (actor: Group, actorId: string) => void;
  createVirtualDeviceActorAffordance: (actorId: string) => Group;
  scenarioRuntimeMismatch: () => boolean;
  /**
   * U7b: display name for a slot from the resolved case the app holds — a name
   * replaces the bundle-derived label, null means the case has no such actor
   * (no nameplate), undefined keeps the bundle-derived label exactly as before.
   */
  resolvedCaseActorName?: ((slotKind: string) => string | null | undefined) | undefined;
  cleanComparatorCapture: () => boolean;
  readActorSlotAssignment: () => StationActorSlotAssignment;
};

export type StationActorStagingResult = {
  patient: Group;
  nurse: Group;
};

/** Pure label helper moved from main.ts; main.ts imports it back. */
export function actorNameplateLabel(prefix: string, actorId: string): string {
  return `${prefix}: ${actorId.replace(/_v\d+$/u, "").replaceAll("_", " ")}`;
}

/** U7b: the resolved case's own name for a slot when the app holds one; undefined keeps the bundle-derived label. */
function nameplateLabelForSlot(
  ctx: StationActorStagingContext,
  slotKind: string,
  prefix: string,
  actorId: string,
): string | undefined {
  const resolvedName = ctx.resolvedCaseActorName?.(slotKind);
  if (resolvedName === null) {
    return undefined;
  }
  return typeof resolvedName === "string" && resolvedName.length > 0
    ? `${prefix}: ${resolvedName}`
    : actorNameplateLabel(prefix, actorId);
}

/** Pure scene-object-name helper moved from main.ts; main.ts imports it back. */
export function runtimeGeneratedSceneObjectName(asset: EncounterRuntimeAsset): string {
  return asset.assetId.replace(/[^a-z0-9:_-]+/giu, "-");
}

/**
 * Stage the four station actor slots in construction order. Returns the two
 * roots the render loop reads afterwards; family and additional_cast stay
 * reachable through the scene graph.
 */
/**
 * Stamp the placement's support verdict on the slot, and gate dependent motion on it.
 *
 * `openClinXrDependentMotionAllowed` is the field SC-05's approach and every animation consumer
 * reads. A placement whose exact support is pending or whose authored frame was refused does not
 * promote and does not move: acceptance-v2.md requires a change to "stop/refuse approach until the
 * new state is accepted through the normal owner", and a warning followed by motion is not that.
 */
function stampSupportAcceptance(slot: Group, placement: EncounterRuntimeActorPlacement): void {
  const acceptance = placement.supportAcceptance;
  if (!acceptance) {
    // Nobody observed. That is distinct from `not_required`, and it must not read as accepted.
    slot.userData["openClinXrSupportReadiness"] = "unobserved";
    slot.userData["openClinXrPlacementAccepted"] = false;
    slot.userData["openClinXrDependentMotionAllowed"] = false;
    return;
  }
  slot.userData["openClinXrRequiredSupportInstanceId"] = acceptance.requiredSupportInstanceId;
  slot.userData["openClinXrObservedSupportInstanceIds"] = [...acceptance.observedSupportInstanceIds];
  slot.userData["openClinXrSupportReadiness"] = acceptance.readiness;
  slot.userData["openClinXrPlacementAccepted"] = acceptance.accepted;
  slot.userData["openClinXrDependentMotionAllowed"] = acceptance.accepted;
  slot.userData["openClinXrSupportRequirementObservation"] = acceptance.observation;
  if (acceptance.refusalReason) {
    slot.userData["openClinXrPlacementRefusalReason"] = acceptance.refusalReason;
  }
}

export function stageStationActors(ctx: StationActorStagingContext, scene: Scene): StationActorStagingResult {
  // #122 — unique slot fill; unfilled slots stay in the graph but are hidden with empty actorId.
  publishRuntimeActorSlotAssignmentEvidence(ctx.encounterBundle(), ctx.slotAssignment());
  // THE OBSERVATION, taken from the scene the room stage already built. The staged assembly runs
  // room -> fixtures -> actors (station-scene-assembly.ts), so every support this encounter mounts
  // is in the graph by the time an actor asks whether its own is.
  const mountedSupportInstanceIds = observeMountedSupportInstances(scene).map(
    (support) => support.supportInstanceId,
  );
  const patientActorId = ctx.actorIdForSlot("primary_patient");
  const patientRuntimeHumanoidAsset = ctx.humanoidAssetForSlot("primary_patient");
  const patientPlacement = ctx.actorPlacement(
    patientActorId || "unfilled_primary_patient",
    defaultPatientActorPlacement,
    mountedSupportInstanceIds,
  );
  const patient = createPrimitiveActorMesh(0x8fb9aa);
  patient.name = iwsdkStationSceneObjects.patientRobertHayes;
  applyStagedPatientRootTransform({
    patient,
    placement: patientPlacement,
    patientActorId,
    applyActorFraming: (actor, actorId) => ctx.applyActorFraming(actor, actorId),
  });
  patient.visible = Boolean(patientActorId) && !ctx.scenarioRuntimeMismatch();
  if (ctx.cleanComparatorCapture()) {
    // #315 follow-up: only the comparator's named subject renders; the patient is the
    // subject for the _patient comparators but NOT for _parent/_nurse (those name family/clinical).
    patient.visible = comparatorCaptureSubjectActorId(ctx.assetLoadingContext()) === patientActorId;
    patient.userData["openClinXrComparatorVisibilityPolicy"] = patient.visible
      ? "shown_as_named_subject_for_clean_humanoid_source_comparator_capture"
      : "hidden_for_clean_humanoid_source_comparator_capture_non_named_actor";
  }
  if (patientActorId) {
    const patientLabel = nameplateLabelForSlot(ctx, "primary_patient", patientPlacement.labelPrefix, patientActorId);
    if (patientLabel !== undefined) patient.add(ctx.createActorNameplate(patientLabel, 0x286b54));
  }
  scene.add(patient);
  // #83/#136: canonical slot kind on the root BEFORE load (never placement.slotKind — stale family tags collide).
  // The placement AS RESOLVED, stamped beside the posture it came with, so an instrument can read
  // what the runtime computed instead of inferring it from a transform. Measured 2026-09-09: the
  // patient slot sat at the manifest's raw x=-0.9 while its posture read `seated`, and a transform
  // alone cannot say whether the seated composition was never called or was called and overwritten.
  patient.userData["openClinXrResolvedPlacement"] = {
    position: { ...patientPlacement.position },
    posture: patientPlacement.posture ?? "standing",
    slotKind: patientPlacement.slotKind,
    // "retain the existing resolved defaults and label their provenance" (brief §3). Without the
    // label a default and an authored value are indistinguishable once composed, so a reviewer
    // reading the runtime cannot tell which placements a clinician actually decided.
    provenance:
      (patientPlacement as { placementProvenance?: string }).placementProvenance ?? "resolved_default",
  };
  patient.userData["openClinXrActorId"] = patientActorId;
  stampSupportAcceptance(patient, patientPlacement);
  if (patientActorId) {
    ctx.assetLoadingContext().setActorSlotByActor(patientActorId, patient);
    loadGeneratedHumanoidIntoActorSlot(ctx.assetLoadingContext(), patient, {
      assetPath: ctx.resolveAssetUrl(patientRuntimeHumanoidAsset),
      assetId: patientRuntimeHumanoidAsset.assetId,
      objectName: runtimeGeneratedSceneObjectName(patientRuntimeHumanoidAsset),
      actorId: patientActorId,
      roleTintColor: 0x8fb9aa,
      verticalOffsetMeters: patientPlacement.verticalOffsetMeters,
      posture: patientPlacement.posture ?? "standing",
      builtBundle: builtBundleOptionsForAsset(patientRuntimeHumanoidAsset),
    });
  } else {
    patient.userData["openClinXrSlotUnfilledReason"] = "no_unique_patient_humanoid_for_station";
  }

  const clinicalActorId = ctx.actorIdForSlot("clinical_team");
  const nurseRuntimeHumanoidAsset = ctx.humanoidAssetForSlot("clinical_team");
  const nursePlacement = ctx.actorPlacement(clinicalActorId || "unfilled_clinical_team", {
    slotKind: "clinical_team",
    position: { x: 1.45, y: 0.95, z: 0.55 },
    scale: { x: 1, y: 1, z: 1 },
    verticalOffsetMeters: -0.95,
    labelPrefix: "Team",
  }, mountedSupportInstanceIds);
  const nurse = createPrimitiveActorMesh(0x5a9bd5);
  nurse.name = iwsdkStationSceneObjects.nurseMariaAlvarez;
  nurse.position.set(nursePlacement.position.x, nursePlacement.position.y, nursePlacement.position.z);
  nurse.visible = Boolean(clinicalActorId) && !ctx.scenarioRuntimeMismatch();
  if (ctx.cleanComparatorCapture()) {
    // #315 follow-up: the nurse comparator's named subject is the clinical actor — show it.
    nurse.visible = comparatorCaptureSubjectActorId(ctx.assetLoadingContext()) === clinicalActorId;
    nurse.userData["openClinXrComparatorVisibilityPolicy"] = nurse.visible
      ? "shown_as_named_subject_for_clean_humanoid_source_comparator_capture"
      : "hidden_for_clean_humanoid_source_comparator_capture_non_named_actor";
  } else if (!clinicalActorId) {
    nurse.visible = false;
  }
  nurse.scale.set(nursePlacement.scale.x, nursePlacement.scale.y, nursePlacement.scale.z);
  // Framing must see both values.  Without these stamps it sees an empty posture
  // and no authored-intent marker, then replaces the authored bedside root with
  // the visual-review fallback (0.64, 0, 0.3) before heading consumption runs.
  nurse.userData["openClinXrSlotKind"] = "clinical_team";
  nurse.userData["openClinXrActorPosture"] = nursePlacement.posture ?? "standing";
  nurse.userData["openClinXrActorId"] = clinicalActorId;
  stampAuthoredFramingIntent(nurse, nursePlacement);
  if (clinicalActorId) ctx.applyActorFraming(nurse, clinicalActorId);
  if (clinicalActorId) {
    const nurseLabel = nameplateLabelForSlot(ctx, "clinical_team", nursePlacement.labelPrefix, clinicalActorId);
    if (nurseLabel !== undefined) nurse.add(ctx.createActorNameplate(nurseLabel, 0x2f65a7));
  }
  scene.add(nurse);
  stampSupportAcceptance(nurse, nursePlacement);
  consumeAuthoredHeading(nurse, nursePlacement, clinicalActorId);
  if (clinicalActorId) {
    ctx.assetLoadingContext().setActorSlotByActor(clinicalActorId, nurse);
    loadGeneratedHumanoidIntoActorSlot(ctx.assetLoadingContext(), nurse, {
      assetPath: ctx.resolveAssetUrl(nurseRuntimeHumanoidAsset),
      assetId: nurseRuntimeHumanoidAsset.assetId,
      objectName: runtimeGeneratedSceneObjectName(nurseRuntimeHumanoidAsset),
      actorId: clinicalActorId,
      roleTintColor: 0x5a9bd5,
      verticalOffsetMeters: nursePlacement.verticalOffsetMeters,
      posture: nursePlacement.posture ?? "standing",
      builtBundle: builtBundleOptionsForAsset(nurseRuntimeHumanoidAsset),
    });
  } else {
    nurse.userData["openClinXrSlotUnfilledReason"] = "no_unique_clinical_humanoid_for_station";
  }

  const familyActorId = ctx.actorIdForSlot("family_or_observer");
  const spouseRuntimeHumanoidAsset = ctx.humanoidAssetForSlot("family_or_observer");
  const spousePlacement = ctx.actorPlacement(familyActorId || "unfilled_family_or_observer", {
    slotKind: "family_or_observer",
    position: { x: -2.0, y: 0.95, z: 0.7 },
    scale: { x: 1, y: 1, z: 1 },
    verticalOffsetMeters: -0.95,
    labelPrefix: "Family",
  }, mountedSupportInstanceIds);
  const spouse = createPrimitiveActorMesh(0xd5a75a);
  spouse.name = iwsdkStationSceneObjects.spouseAnnaHayes;
  spouse.position.set(spousePlacement.position.x, spousePlacement.position.y, spousePlacement.position.z);
  spouse.visible = Boolean(familyActorId) && !ctx.scenarioRuntimeMismatch();
  if (ctx.cleanComparatorCapture()) {
    // #315 follow-up: the parent comparator's named subject is the family actor — show it.
    spouse.visible = comparatorCaptureSubjectActorId(ctx.assetLoadingContext()) === familyActorId;
    spouse.userData["openClinXrComparatorVisibilityPolicy"] = spouse.visible
      ? "shown_as_named_subject_for_clean_humanoid_source_comparator_capture"
      : "hidden_for_clean_humanoid_source_comparator_capture_non_named_actor";
  } else if (!familyActorId) {
    spouse.visible = false;
  }
  if (ctx.encounterBundle().scenarioId === "peds_asthma_parent_anxiety_v1" && familyActorId) {
    // #591: a SEATED parent stays on her authored family_chair anchor (#574) — moving her
    // XZ off the chair unseats her (pre-fix live: slot (1.42, 0.04) vs chair (−0.55, −0.75),
    // feet 0.256 m above the floor). Standing parents keep the three-actor review reframe.
    if (spousePlacement.posture === "seated") {
      spouse.rotation.y = -0.26;
      spouse.userData["openClinXrDynamicScenePolicy"] =
        "parent_seated_on_authored_family_chair_anchor_for_visible_three_actor_review";
    } else {
      spouse.position.x = Math.max(spouse.position.x, -1.42);
      spouse.position.z = 0.42;
      spouse.rotation.y = -0.26;
      spouse.userData["openClinXrDynamicScenePolicy"] = "parent_actor_reframed_from_case_defined_parent_chair_zone_for_visible_three_actor_review";
    }
  }
  // #591: stamp slot identity BEFORE framing — the framing's seated guard reads these, and
  // they were previously written only after applyCleanEncounterVisualReviewActorFraming ran.
  spouse.userData["openClinXrSlotKind"] = "family_or_observer";
  spouse.userData["openClinXrActorPosture"] = spousePlacement.posture ?? "standing";
  spouse.userData["openClinXrActorId"] = familyActorId;
  spouse.scale.set(spousePlacement.scale.x, spousePlacement.scale.y, spousePlacement.scale.z);
  stampAuthoredFramingIntent(spouse, spousePlacement);
  if (familyActorId) ctx.applyActorFraming(spouse, familyActorId);
  stampSupportAcceptance(spouse, spousePlacement);
  consumeAuthoredHeading(spouse, spousePlacement, familyActorId);
  if (familyActorId) {
    const spouseLabel = nameplateLabelForSlot(ctx, "family_or_observer", spousePlacement.labelPrefix, familyActorId);
    if (spouseLabel !== undefined) spouse.add(ctx.createActorNameplate(spouseLabel, 0x9b642d));
  }
  scene.add(spouse);
  if (familyActorId) {
    ctx.assetLoadingContext().setActorSlotByActor(familyActorId, spouse);
    loadGeneratedHumanoidIntoActorSlot(ctx.assetLoadingContext(), spouse, {
      assetPath: ctx.resolveAssetUrl(spouseRuntimeHumanoidAsset),
      assetId: spouseRuntimeHumanoidAsset.assetId,
      objectName: runtimeGeneratedSceneObjectName(spouseRuntimeHumanoidAsset),
      actorId: familyActorId,
      roleTintColor: 0xd5a75a,
      verticalOffsetMeters: spousePlacement.verticalOffsetMeters,
      posture: spousePlacement.posture ?? "standing",
      builtBundle: builtBundleOptionsForAsset(spouseRuntimeHumanoidAsset),
    });
  } else {
    spouse.userData["openClinXrSlotUnfilledReason"] = "no_unique_family_humanoid_for_station";
  }

  // #122/#123 fourth slot — placement SSOT (team-adjacent secondary), not doorway hardcode.
  const additionalActorId = ctx.actorIdForSlot("additional_cast");
  const additionalRuntimeHumanoidAsset = ctx.humanoidAssetForSlot("additional_cast");
  const additionalPlacement = ctx.actorPlacement(
    additionalActorId || "unfilled_additional_cast",
    additionalCastPlacementFallback(),
    mountedSupportInstanceIds,
  );
  const additional = createPrimitiveActorMesh(0x7c6bb5);
  additional.name = "runtime_additional_cast_slot";
  additional.position.set(additionalPlacement.position.x, additionalPlacement.position.y, additionalPlacement.position.z);
  additional.visible = Boolean(additionalActorId) && !ctx.scenarioRuntimeMismatch();
  if (ctx.cleanComparatorCapture() || !additionalActorId) {
    additional.visible = false;
    if (ctx.cleanComparatorCapture()) {
      additional.userData["openClinXrComparatorVisibilityPolicy"] = "hidden_for_clean_humanoid_source_comparator_capture";
    }
  }
  additional.scale.set(additionalPlacement.scale.x, additionalPlacement.scale.y, additionalPlacement.scale.z);
  stampAuthoredFramingIntent(additional, additionalPlacement);
  // The scene-closure resident's authored point is a locomotion START, not a static bedside
  // composition. Its approach executor owns the root path and stance lock; preserving the start
  // through the static framing pass changes the measured foot-contact solution before walking.
  if (ctx.encounterBundle().scenarioId === "scene_closure_supine_bedside_v1") {
    additional.userData["openClinXrPreserveResolvedPlacement"] = false;
  }
  additional.userData["openClinXrSlotKind"] = "additional_cast";
  additional.userData["openClinXrActorPosture"] = additionalPlacement.posture ?? "standing";
  additional.userData["openClinXrActorId"] = additionalActorId;
  if (additionalActorId) ctx.applyActorFraming(additional, additionalActorId);
  // THE AUTHORED HEADING IS CONSUMED HERE, and it is applied AFTER framing on purpose. This slot
  // was the only one that consumed it; `consumeAuthoredHeading` now serves patient and clinical
  // too, and the rationale that used to live inline lives on that function.
  stampSupportAcceptance(additional, additionalPlacement);
  consumeAuthoredHeading(additional, additionalPlacement, additionalActorId);
  if (additionalActorId) {
    const additionalLabel = nameplateLabelForSlot(ctx, "additional_cast", additionalPlacement.labelPrefix, additionalActorId);
    if (additionalLabel !== undefined) additional.add(ctx.createActorNameplate(additionalLabel, 0x5b4a9a));
  }
  scene.add(additional);
  if (additionalActorId) {
    ctx.assetLoadingContext().setActorSlotByActor(additionalActorId, additional);
    loadGeneratedHumanoidIntoActorSlot(ctx.assetLoadingContext(), additional, {
      assetPath: ctx.resolveAssetUrl(additionalRuntimeHumanoidAsset),
      assetId: additionalRuntimeHumanoidAsset.assetId,
      objectName: runtimeGeneratedSceneObjectName(additionalRuntimeHumanoidAsset),
      actorId: additionalActorId,
      roleTintColor: 0x7c6bb5,
      verticalOffsetMeters: additionalPlacement.verticalOffsetMeters,
      posture: additionalPlacement.posture ?? "standing",
      builtBundle: builtBundleOptionsForAsset(additionalRuntimeHumanoidAsset),
    });
  } else {
    additional.userData["openClinXrSlotUnfilledReason"] = "no_remaining_unique_humanoid_for_additional_slot";
  }
  const slotEvidence = ctx.readActorSlotAssignment();
  if (slotEvidence) {
    scene.userData["openClinXrNotStagedActorIds"] = slotEvidence.notStagedActorIds;
    scene.userData["openClinXrActorSlotAssignment"] = slotEvidence;
  }

  return { patient, nurse };
}
