/** Synthesize the learner runtime bundle from a built play (split from built-bundle-play.ts). */

import { resolveEnvironmentShellDescriptor } from "@openclinxr/asset-registry";
import {
  DEFAULT_PATIENT_CHAIR_POSITION,
  DEFAULT_STRETCHER_POSITION,
} from "@openclinxr/asset-registry/actor-posture";
import { resolveFixtureSlotPosition } from "@openclinxr/asset-registry/environment-zone-templates";
import type {
  EncounterRuntimeActorAsset,
  EncounterRuntimeAsset,
  EncounterRuntimeSceneManifest,
  LearnerRuntimeAssetBundle,
} from "@openclinxr/asset-registry/runtime-bundles";
import { assignRuntimeActorSlots } from "@openclinxr/xr-runtime-state";
import type { BuiltBundlePlay } from "./built-bundle-resolve.js";

export function builtBundleActorFor(
  play: Extract<BuiltBundlePlay, { kind: "built" }>,
  actorId: string,
): Extract<BuiltBundlePlay, { kind: "built" }>["actors"][number] | undefined {
  return play.actors.find((a) => a.actorId === actorId);
}

export function builtBundleGlbUrlForActor(play: BuiltBundlePlay, actorId: string): string | undefined {
  return play.kind === "built" ? builtBundleActorFor(play, actorId)?.glb : undefined;
}

const NOT_EVIDENCE_FOR = [
  "production_asset_readiness",
  "quest_readiness",
  "clinical_validity",
  "scoring_validity",
] as const;

const ACTOR_ROLES = new Set([
  "patient", "nurse", "spouse", "family", "family_member", "parent", "consultant",
  "physician", "interpreter", "respiratory_therapist", "nurse_observer", "other",
]);

function bundleAsset(input: {
  assetId: string;
  kind: EncounterRuntimeAsset["kind"];
  displayName: string;
  url: string;
  slotName: string;
  provenanceRefs: string[];
  sha256?: string | undefined;
}): EncounterRuntimeAsset {
  return {
    assetId: input.assetId,
    version: "built-bundle-v1",
    kind: input.kind,
    displayName: input.displayName,
    scenarioAssetId: input.assetId,
    blob: {
      storeKind: "app_public_fixture",
      containerName: "built-bundle",
      blobName: input.slotName,
      ...(input.sha256 !== undefined ? { contentHash: input.sha256 } : {}),
      url: input.url,
    },
    reviewStatus: "approved_for_local_runtime",
    provenanceRefs: input.provenanceRefs,
    notEvidenceFor: [...NOT_EVIDENCE_FOR],
  };
}

function slotNameOf(url: string): string {
  return url.split(/[?#]/u, 1)[0]?.split("/").at(-1) ?? "built-file";
}

/**
 * LAY2: the descriptor anchor a planned supine/seated placement composes
 * against. This mirrors supportedActorPlacementPosition's anchor choice
 * (declared slot → family chair → shipped defaults) so the plant offset
 * below lands the actor exactly on the planned centre: composed =
 * anchor + (planned − anchor).
 */
function plannedAnchorFor(input: {
  environmentId: string;
  supportInstanceId?: string | undefined;
  posture: "standing" | "seated" | "supine";
  slotKind: string;
}): { x: number; y: number; z: number } | undefined {
  const descriptor = resolveEnvironmentShellDescriptor(input.environmentId).descriptor;
  const room = {
    widthMeters: descriptor.roomWidthMeters,
    depthMeters: descriptor.roomDepthMeters,
    heightMeters: descriptor.roomHeightMeters,
  };
  const slotId = input.supportInstanceId?.startsWith(`${input.environmentId}:`)
    ? input.supportInstanceId.slice(input.environmentId.length + 1)
    : undefined;
  const declared = slotId !== undefined
    ? descriptor.fixtureSlots.find((slot) => slot.slotId === slotId)
    : undefined;
  if (declared !== undefined) return resolveFixtureSlotPosition(declared, room, room);
  if (input.posture === "supine") return { ...DEFAULT_STRETCHER_POSITION };
  if (input.posture === "seated") {
    if (input.slotKind === "family_or_observer") {
      const familyChair = descriptor.fixtureSlots.find((slot) => slot.slotId === "family_chair");
      if (familyChair !== undefined) return resolveFixtureSlotPosition(familyChair, room, room);
    }
    return { ...DEFAULT_PATIENT_CHAIR_POSITION };
  }
  return undefined;
}

const SLOT_LABEL_PREFIX: Readonly<Record<string, string>> = {
  primary_patient: "Patient",
  clinical_team: "Team",
  family_or_observer: "Family",
  additional_cast: "Additional",
};

/**
 * Build the learner runtime bundle for a built case from its play manifest.
 * Station context lines come from the resolved authored case (the caller
 * passes the explicit-case station context), never from shipped fixtures.
 */
export function synthesizeLearnerBundleFromBuiltBundle(
  play: Extract<BuiltBundlePlay, { kind: "built" }>,
  input: {
    scenarioId: string;
    version: number;
    environmentId: string;
    stationId: string;
    stationContext?: EncounterRuntimeSceneManifest["stationContext"] | undefined;
  },
): LearnerRuntimeAssetBundle {
  const actors: EncounterRuntimeActorAsset[] = play.actors.map((actor, index) => {
    const provenanceRefs = [`built-bundle:${play.bundleIdentity}`];
    if (actor.lodCatalog !== undefined) provenanceRefs.push(`built-bundle-lod:${actor.lodCatalog}`);
    if (actor.hairIndex !== undefined) provenanceRefs.push(`built-bundle-hair-index:${actor.hairIndex}`);
    if (actor.hairGroom !== undefined) provenanceRefs.push(`built-bundle-hair-groom:${actor.hairGroom}`);
    if (actor.restingPose !== undefined) provenanceRefs.push(`built-bundle-resting-pose:${actor.restingPose}`);
    if (actor.skinHigh !== undefined) provenanceRefs.push(`built-bundle-skin-high:${actor.skinHigh}`);
    return {
      actorId: actor.actorId,
      embodiment: "humanoid",
      role: (ACTOR_ROLES.has(actor.role) ? actor.role : "other") as EncounterRuntimeActorAsset["role"],
      ...(actor.displayName !== undefined ? { displayName: actor.displayName } : {}),
      model: bundleAsset({
        assetId: `built_person_${index}`,
        kind: "humanoid_model",
        displayName: `Built person ${index + 1}`,
        url: actor.glb,
        slotName: slotNameOf(actor.glb),
        provenanceRefs,
        sha256: actor.glbSha256,
      }),
      animationClips: [],
      gazeProfile: { defaultTarget: "learner_camera", supportsActorTargets: true },
    };
  });
  const environment = bundleAsset({
    assetId: "built_room",
    kind: "environment_model",
    displayName: "Built room",
    url: play.room.glb,
    slotName: slotNameOf(play.room.glb),
    provenanceRefs: [`built-bundle:${play.bundleIdentity}`],
  });
  const equipment = play.equipment.map((row, index) =>
    bundleAsset({
      assetId: `built_equipment_${index}`,
      kind: "equipment_model",
      displayName: row.equipmentId,
      url: row.glb,
      slotName: slotNameOf(row.glb),
      provenanceRefs: [`built-bundle:${play.bundleIdentity}`],
    }),
  );
  const stationContext: EncounterRuntimeSceneManifest["stationContext"] = input.stationContext ?? {
    title: input.scenarioId,
    subtitle: "",
    chiefConcern: "",
    initialVitals: "",
    interruption: "",
    stageAriaLabel: "Built case stage",
    canvasAriaLabel: "Built case canvas",
    initialDialogueText: "",
  };
  // LAY2: planned placements from the served layout ride the SAME manifest
  // tables shipped cases use (actorPlacements/equipmentPlacements) — no
  // second placement table. Absent layout = today's empty tables.
  const layout = play.layout;
  const actorPlacements: EncounterRuntimeSceneManifest["actorPlacements"] = {};
  const equipmentPlacements: EncounterRuntimeSceneManifest["equipmentPlacements"] = {};
  if (layout !== undefined) {
    const assignment = assignRuntimeActorSlots(
      play.actors.map((actor) => ({ actorId: actor.actorId, role: actor.role, embodiment: "humanoid" as const })),
    );
    const slotKindByActorId = new Map<string, string>();
    // stagedActorIds is parallel to this slot order (runtime-actor-slots.ts).
    (["primary_patient", "clinical_team", "family_or_observer", "additional_cast"] as const).forEach((slotKind, index) => {
      const actorId = assignment.stagedActorIds[index] ?? "";
      if (actorId.length > 0) slotKindByActorId.set(actorId, slotKind);
    });
    for (const served of layout.actors) {
      const slotKind = slotKindByActorId.get(served.actorId);
      if (slotKind === undefined) continue;
      const support = layout.supports.find((row) => row.actorId === served.actorId);
      const anchor = plannedAnchorFor({
        environmentId: input.environmentId,
        posture: served.posture,
        slotKind,
        ...(served.supportInstanceId !== undefined ? { supportInstanceId: served.supportInstanceId } : {}),
      });
      actorPlacements[served.actorId] = {
        slotKind: slotKind as EncounterRuntimeSceneManifest["actorPlacements"][string]["slotKind"],
        posture: served.posture,
        position: { x: served.position.x, y: 0, z: served.position.z },
        scale: { x: 1, y: 1, z: 1 },
        verticalOffsetMeters: 0,
        labelPrefix: SLOT_LABEL_PREFIX[slotKind] ?? "Actor",
        headingRadians: served.headingRadians,
        placementProvenance: "authored_intent",
        ...(served.supportInstanceId !== undefined ? { supportInstanceId: served.supportInstanceId } : {}),
        ...(anchor !== undefined && served.posture !== "standing"
          ? { plantOffsetMeters: { x: served.position.x - anchor.x, y: 0, z: served.position.z - anchor.z } }
          : {}),
        ...(support !== undefined
          ? {
              supportMount: {
                glbFileName: support.glbFileName,
                fixtureSlotId: support.fixtureSlotId,
                headingRadians: support.headingRadians,
                footprintMeters: support.footprintMeters,
                ...(support.deckTopYMeters !== undefined ? { deckTopYMeters: support.deckTopYMeters } : {}),
                ...(support.seatHeightMeters !== undefined ? { seatHeightMeters: support.seatHeightMeters } : {}),
              },
            }
          : {}),
      };
    }
    for (const row of layout.equipment) {
      // No equipmentId field: a placement-only entry is a legacy map-only
      // key, which planStationEquipmentMounts mounts in map order. With the
      // field set it becomes a realized key that only a bundle equipment
      // row can consume — and built bundles carry no equipment rows, so
      // the planned monitor would never mount.
      equipmentPlacements[row.equipmentId] = {
        position: { x: row.position.x, y: 0, z: row.position.z },
        label: row.label,
        interactionCueIds: [],
        headingRadians: row.headingRadians,
      };
    }
  }
  const sceneManifest: EncounterRuntimeSceneManifest = {
    schemaVersion: "openclinxr.runtime-scene-manifest.v1",
    manifestId: `built-bundle-${play.bundleIdentity.slice(0, 12)}`,
    source: "generated_scene_pipeline",
    scenarioId: input.scenarioId,
    stationId: input.stationId,
    environmentId: input.environmentId,
    stationContext,
    dialogueTurns: [],
    actorPlacements,
    equipmentPlacements,
    roomProps: [],
    ...(layout !== undefined && layout.wallFixtures.length > 0 ? { plannedWallFixtures: layout.wallFixtures } : {}),
    ...(layout?.learnerStart !== undefined ? { plannedLearnerStart: layout.learnerStart } : {}),
    productionReadinessClaimed: false,
    notEvidenceFor: [...NOT_EVIDENCE_FOR],
  };
  return {
    bundleId: `built-bundle:${play.bundleIdentity}`,
    stationId: input.stationId,
    scenarioId: input.scenarioId,
    assetStoreKind: "app_public_fixture",
    environment,
    actors,
    equipment: play.equipment.map((row, index) => ({ equipmentId: row.equipmentId, model: equipment[index]! })),
    uiSurfaces: [],
    sceneManifest,
    evidenceGateRefs: [],
    assemblyAuditMetadata: {
      schemaVersion: "openclinxr.runtime-bundle-assembly-audit.v1",
      claimBoundary: "asset_reference_audit_metadata_not_materialized_assets",
      sourceDefinitionRefs: [`built-bundle:${play.bundleIdentity}`],
      workOrderRefs: [],
      factoryRequestRefs: [],
      generatedAssetRefs: [],
      humanoidMetadataRefs: [],
      remediationPlanRefs: [],
      evidenceGateIds: [],
      fallbackPosture: {
        usesLocalFixtureFallbackAssets: false,
        fallbackAssetIds: [],
        learnerUseBlockedUntilEvidenceGatesAttach: true,
      },
      notEvidenceFor: [...NOT_EVIDENCE_FOR],
    },
    generatedAt: new Date().toISOString(),
    expiresAt: null,
    frozenForEncounter: true,
    notEvidenceFor: [...NOT_EVIDENCE_FOR],
    identityScope: "learner_runtime_opaque_bundle",
  };
}
