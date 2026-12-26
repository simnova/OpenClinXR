export type { StationClinicalTouchSource, StationPointerInteractionContext } from "./station-interaction.js";
export { wireStationPointerInteraction } from "./station-interaction.js";
export type {
  StationSceneActorsStage,
  StationSceneAssembly,
  StationSceneBuiltStage,
  StationSceneFixturesStage,
  StationSceneInteractionStage,
  StationScenePanelsStage,
  StationSceneRoomStage,
  StationSceneStage,
} from "./station-scene-assembly.js";
export { assembleStationScene } from "./station-scene-assembly.js";

/**
 * Station room shell and environment loading — extracted from apps/ui-xr/src/main.ts
 * Lines ~3010-3202: #44 station shell from shared environmentId descriptor,
 * Case-env glTF handoff, #336 generated Infinigen room, Env glTF container,
 * Load produced/stub env glTF, bed, monitor, scenario mismatch panel.
 * Ends where fixture and equipment role suppression begins (#186 / #140 / #185).
 */

import type { EncounterRuntimeAsset } from "@openclinxr/asset-registry/runtime-bundles";
import type {
  ApplyStationInteriorLightingForEnvironment,
  StationRoomContext,
  StationRoomResolvedScenario,
  StationRoomResult,
  StationRoomScenarioTheme,
} from "./types.js";

export {
  actorNameplateLabel,
  runtimeGeneratedSceneObjectName,
  type StationActorSlotAssignment,
  type StationActorSlotKind,
  type StationActorStagingContext,
  type StationActorStagingResult,
  stageStationActors,
} from "./actor-staging.js";
export { observeMountedSupportInstances } from "./mounted-support-observation.js";
export {
  applyStagedPatientRootTransform,
  defaultPatientActorPlacement,
  resolveRuntimeActorPlacement,
} from "./runtime-actor-placement.js";
// The context and result types are the package's contract with main.ts, which declares its
// own local variables against them. Re-export them.
export type { ApplyStationInteriorLightingForEnvironment, StationRoomContext, StationRoomResolvedScenario, StationRoomResult, StationRoomScenarioTheme };

// Direct imports of functions previously passed through context
import { addReusableExteriorPreEncounterRoom as addPackageReusableExteriorPreEncounterRoom, addScenarioSpecificClinicalSetDressing as addPackageScenarioSpecificClinicalSetDressing, loadGeneratedEnvironmentIntoSceneSlot as loadPackageGeneratedEnvironmentIntoSceneSlot } from "@openclinxr/xr-asset-loading";
import { shouldSuppressGeneratedEnvironmentShell as shouldPackageSuppressGeneratedEnvironmentShell } from "@openclinxr/xr-capture-evidence";
import { loadInfinigenEnvironmentIntoStation, mountStationEnvironmentForRuntime } from "@openclinxr/xr-scene";
import { createReadableVrTextPanel } from "@openclinxr/xr-scene-cues";
import { enableCaptureRendererShadowMap, markFloorReceiveShadow, normalizeGltfEquipmentMount, REAL_EQUIPMENT_GLTF_BY_ID, stationContextForScenario } from "@openclinxr/xr-station";
import type { Object3D, PerspectiveCamera, Scene, WebGLRenderer } from "three";
import { Box3, BoxGeometry, Color, Group, Mesh, MeshStandardMaterial, Vector3 } from "three";
import type { GLTF } from "three/addons/loaders/GLTFLoader.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { runtimeGeneratedSceneObjectName } from "./actor-staging.js";

/**
 * Build the station room shell and load environment assets.
 * This covers the phase from line ~3010 to ~3202 in main.ts:
 * - #44: station shell from shared environmentId descriptor
 * - Case-env glTF handoff (factory caseDerivedVirtualEnvironment -> player load)
 * - #336: generated Infinigen room selected by environmentId; procedural box stays as fallback
 * - Env glTF container for factory-produced world assets
 * - Load produced/stub env glTF into the container when available
 * - Bed and monitor meshes
 * - Scenario mismatch panel
 * - Environment shell loading
 * Ends where fixture and equipment role suppression begins (#186 / #140 / #185).
 */
export async function buildStationRoomShell(
  ctx: StationRoomContext,
  scene: Scene,
  renderer: WebGLRenderer,
  _camera: PerspectiveCamera,
): Promise<StationRoomResult> {
  const {
    scenarioId,
    encounterBundle,
    scenarioTheme,
    selectedCaptureMode,
    isCaptureShadowPath,
    hideRoomForCleanCapture,
    edBayVisibleCapture,
    selectedScenarioRuntimeMismatch,
    resolvedScenario,
    bundlePlaceholderMismatch,
    activeEnvironmentId,
    stationInteriorLightingVariantId,
    runtimeSceneObjectPrefix,
    assetLoadingContext,
    iwsdkStationSceneObjects,
    applyStationInteriorLightingForEnvironment,
    addScenarioExpectationPanel,
    onReusableExteriorAnteroom,
    resolveEmulatorRuntimeAssetUrl,
    isDynamicGeneratedEncounterSceneMode,
  } = ctx;

  const bundle = encounterBundle();
  const theme = scenarioTheme();
  const prefix = runtimeSceneObjectPrefix();

  // Apply station interior lighting
  await applyStationInteriorLightingForEnvironment({
    scene,
    renderer,
    environmentId: activeEnvironmentId(),
    variantId: stationInteriorLightingVariantId(),
    ambientLightName: iwsdkStationSceneObjects.ambientLight,
    keyLightName: iwsdkStationSceneObjects.keyLight,
    keyCastShadow: isCaptureShadowPath(selectedCaptureMode()),
  });

  // Add reusable exterior pre-encounter room (anteroom). Bridge the SAME created root
  // into the app synchronously, before any panel callback runs below.
  addPackageReusableExteriorPreEncounterRoom(assetLoadingContext(), scene, theme, (room: Group | null) => {
    onReusableExteriorAnteroom?.(room);
  });

  // #44: station shell from shared environmentId descriptor (not scenarioId doorway tint alone).
  const envId = activeEnvironmentId();
  const stationEnvironment = await mountStationEnvironmentForRuntime({
    environmentId: envId,
    environment: bundle.environment,
    ...(bundle.sceneManifest?.fixtureSlotPlacements
      ? { fixtureSlotPlacements: bundle.sceneManifest.fixtureSlotPlacements }
      : {}),
  });

  // Floor mesh from environment or fallback procedural box
  const floor = (stationEnvironment.userData["floorMesh"] as Mesh | undefined)
    ?? new Mesh(
      new BoxGeometry(7, 0.08, 3.45),
      new MeshStandardMaterial({ color: theme.floorColor, roughness: 0.8 }),
    );
  floor.name = iwsdkStationSceneObjects.floor;

  if (isCaptureShadowPath(selectedCaptureMode())) {
    enableCaptureRendererShadowMap(renderer);
    markFloorReceiveShadow(floor);
  }

  floor.userData["openClinXrSceneNecessityPolicy"] = "dynamic_encounter_world_floor_from_environment_descriptor";
  floor.userData["openClinXrEncounterSpecificRuntimeTheme"] = "floor_color_derived_from_environmentId_descriptor";
  floor.userData["openClinXrPortalBoundaryPolicy"] = "belongs_to_dynamic_world_on_encounter_side_of_doorway";

  if (hideRoomForCleanCapture()) {
    stationEnvironment.visible = false;
    floor.visible = false;
    floor.userData["openClinXrComparatorVisibilityPolicy"] = "hidden_for_clean_humanoid_source_comparator_capture";
  } else if (edBayVisibleCapture()) {
    floor.userData["openClinXrComparatorVisibilityPolicy"] = "kept_visible_for_ed_bay_visible_comparator_capture";
  }

  // Case-env glTF handoff (factory caseDerivedVirtualEnvironment -> player load).
  // #85 + #189: NEVER load a humanoid/candidate GLB as "environment".
  floor.userData["caseDerivedVirtualEnvGltfHandoff"] = {
    gltfAssetUrl: null,
    policy: "gltf handoff reserved for factory-produced ROOM shells only; humanoid candidates are actors via loadGeneratedHumanoidIntoActorSlot, never environment",
    source: "factory case spec derivation + tech vet",
    producedManifestPath: (() => {
      const sid = bundle.scenarioId;
      const room = sid === "peds_asthma_parent_anxiety_v1"
        ? "peds_asthma_clinic_exam_room"
        : sid === "ed_chest_pain_priority_v1"
          ? "ed_trauma_bay"
          : null;
      return room ? `/tmp/openclinxr-produced-env-gltf-${room}.json` : null;
    })(),
    producedGltfUrl: null as string | null,
  };

  scene.add(stationEnvironment);
  scene.userData["openClinXrStationEnvironment"] = {
    environmentId: envId,
    floorColor: stationEnvironment.userData["floorColor"],
    roomDepthMeters: stationEnvironment.userData["roomDepthMeters"],
    environmentFallbackActive: stationEnvironment.userData["environmentFallbackActive"],
  };

  // #336: generated Infinigen room selected by environmentId; procedural box stays as fallback.
  // F4: a built bundle's room loads from its own slot URL instead of the
  // shipped environmentId table — the parametric fixtures stay mounted.
  const builtRoomUrl = ((): string | undefined => {
    const url = resolveEmulatorRuntimeAssetUrl(bundle.environment);
    return url.includes("/built-bundle/") ? url : undefined;
  })();
  // LAY2: planned support mounts ride the actor placements (supportMount).
  // When any exist, they replace the descriptor fixtures: each planned
  // support GLB mounts at its planned centre/yaw under the same fixture
  // slot id (so support observation and composition see it), parametric
  // fixtures the plan duplicates or crosses are removed, and the planned
  // medical services panel mounts on its planned wall. No planned mounts =
  // the P1 built-stretcher branch below, byte-identical to before.
  const plannedSupportMounts = Object.entries(bundle.sceneManifest?.actorPlacements ?? {})
    .flatMap(([actorId, placement]) => placement.supportMount !== undefined
      ? [{ actorId, placement, supportMount: placement.supportMount }]
      : []);
  const plannedWallFixtures = bundle.sceneManifest?.plannedWallFixtures ?? [];
  const plannedPanelFixture = plannedWallFixtures.find((fixture) => fixture.name === "Medical services panel");
  if (builtRoomUrl !== undefined && !hideRoomForCleanCapture() && plannedSupportMounts.length > 0) {
    const rectFor = (mount: (typeof plannedSupportMounts)[number]): { minX: number; maxX: number; minZ: number; maxZ: number } => {
      // Plan footprint extents map axis-preservingly to runtime (the
      // plan→runtime reflection keeps x extents on X and z extents on Z),
      // whatever yaw the GLB mount itself carries.
      const fp = mount.supportMount.footprintMeters ?? { w: 0.6, d: 0.6 };
      return {
        minX: mount.placement.position.x - fp.w / 2, maxX: mount.placement.position.x + fp.w / 2,
        minZ: mount.placement.position.z - fp.d / 2, maxZ: mount.placement.position.z + fp.d / 2,
      };
    };
    const plannedRects = plannedSupportMounts.map(rectFor);
    const removedFixtureSlotIds: string[] = [];
    const fixtureRoots: Object3D[] = [];
    stationEnvironment.traverse((node) => {
      if (node.parent === stationEnvironment && typeof node.userData["fixtureSlotId"] === "string") fixtureRoots.push(node);
    });
    for (const root of fixtureRoots) {
      const slotId = String(root.userData["fixtureSlotId"]);
      if (slotId === "learner_start") continue;
      const replacesPlannedSupport = plannedSupportMounts.some((mount) => mount.supportMount.fixtureSlotId === slotId);
      const duplicateDoorLeaf = slotId === "door_leaf";
      const duplicateWallBoard = slotId === "wall_board" && plannedPanelFixture !== undefined;
      let crossesPlanned = false;
      if (!replacesPlannedSupport && !duplicateDoorLeaf && !duplicateWallBoard) {
        const box = new Box3().setFromObject(root);
        crossesPlanned = plannedRects.some(
          (rect) => box.min.x < rect.maxX && box.max.x > rect.minX && box.min.z < rect.maxZ && box.max.z > rect.minZ,
        );
      }
      if (replacesPlannedSupport || duplicateDoorLeaf || duplicateWallBoard || crossesPlanned) {
        root.removeFromParent();
        removedFixtureSlotIds.push(slotId);
      }
    }
    stationEnvironment.userData["openClinXrPlannedRemovedFixtureSlotIds"] = removedFixtureSlotIds;
    for (const { supportMount, placement } of plannedSupportMounts) {
      const slot = new Group();
      slot.name = `openclinxr.planned-support.${supportMount.fixtureSlotId}`;
      slot.position.set(placement.position.x, 0, placement.position.z);
      slot.userData["fixtureSlotId"] = supportMount.fixtureSlotId;
      slot.userData["openClinXrPlannedSupport"] = true;
      // Supine plant finds its support by this stamp (builtBundlePlay.findStretcher).
      if (supportMount.deckTopYMeters !== undefined) slot.userData["openClinXrBuiltStretcherSupport"] = true;
      if (supportMount.deckTopYMeters !== undefined) slot.userData["deckTopYMeters"] = supportMount.deckTopYMeters;
      if (supportMount.seatHeightMeters !== undefined) slot.userData["seatHeightMeters"] = supportMount.seatHeightMeters;
      // No openClinXrEquipmentId stamp: normalizeGltfEquipmentMount would
      // footprint-fit the GLB to its parametric envelope and re-stamp the
      // parametric deck, shrinking the planned support and floating the
      // patient off the measured deck. Planned mounts keep true GLB size
      // and the measured deck stamped above.
      stationEnvironment.add(slot);
      new GLTFLoader().load(
        `/xr-assets/medical-equipment/${supportMount.glbFileName}`,
        (gltf: GLTF) => {
          gltf.scene.rotation.y = supportMount.headingRadians;
          gltf.scene.updateMatrixWorld(true);
          const centre = new Box3().setFromObject(gltf.scene).getCenter(new Vector3());
          gltf.scene.position.x -= centre.x;
          gltf.scene.position.z -= centre.z;
          slot.add(normalizeGltfEquipmentMount(gltf.scene, slot));
          if (supportMount.deckTopYMeters !== undefined) {
            slot.userData["deckTopYMeters"] = supportMount.deckTopYMeters;
            gltf.scene.userData["deckTopYMeters"] = supportMount.deckTopYMeters;
          }
          if (supportMount.seatHeightMeters !== undefined) {
            slot.userData["seatHeightMeters"] = supportMount.seatHeightMeters;
          }
        },
        undefined,
        () => {
          slot.removeFromParent();
        },
      );
    }
    if (plannedPanelFixture !== undefined) {
      const alongZ = plannedPanelFixture.wall === "west" || plannedPanelFixture.wall === "east";
      const panel = new Mesh(
        new BoxGeometry(alongZ ? 0.25 : plannedPanelFixture.lengthM, 1.0, alongZ ? plannedPanelFixture.lengthM : 0.25),
        new MeshStandardMaterial({ color: 0xe8edf2, roughness: 0.6 }),
      );
      panel.name = "openclinxr.planned-medical-services-panel";
      panel.position.set(plannedPanelFixture.centre.x, plannedPanelFixture.centre.y, plannedPanelFixture.centre.z);
      panel.userData["openClinXrPlannedWallFixture"] = plannedPanelFixture.name;
      stationEnvironment.add(panel);
    }
  } else if (builtRoomUrl !== undefined && !hideRoomForCleanCapture()) {
    // P1 point 6: a built room mounts the measured bank stretcher GLB at the
    // descriptor's stretcher slot through the equipment mount normalization
    // (deck stamp + grounding), replacing the parametric box fixture. The
    // GLB's length runs along local Z, so it is yawed a quarter turn onto
    // the room's X-axis deck with its tall head end at -X (the pillow end
    // the supine plant aligns to). Shipped rooms never take this branch.
    const proceduralFixture: Object3D | null = ((): Object3D | null => {
      let found: Object3D | null = null;
      stationEnvironment.traverse((node) => {
        if (found === null && node.userData["fixtureSlotId"] === "stretcher") found = node;
      });
      return found;
    })();
    if (proceduralFixture !== null) {
      const slot = new Group();
      slot.name = proceduralFixture.name;
      slot.position.set(proceduralFixture.position.x, 0, proceduralFixture.position.z);
      slot.userData["fixtureSlotId"] = "stretcher";
      slot.userData["openClinXrBuiltStretcherSupport"] = true;
      slot.userData["deckTopYMeters"] = 0.725;
      slot.userData["openClinXrEquipmentId"] = "stretcher_equipment";
      stationEnvironment.add(slot);
      new GLTFLoader().load(
        `/xr-assets/medical-equipment/${REAL_EQUIPMENT_GLTF_BY_ID["stretcher_equipment"]}`,
        (gltf: GLTF) => {
          gltf.scene.rotation.y = Math.PI / 2;
          slot.add(normalizeGltfEquipmentMount(gltf.scene, slot));
          slot.userData["deckTopYMeters"] = 0.725;
          proceduralFixture.removeFromParent();
        },
        undefined,
        () => {
          slot.removeFromParent();
        },
      );
    }
  }
  if (!hideRoomForCleanCapture() && stationEnvironment.userData["openClinXrCompiledRoom"] !== true) {
    loadInfinigenEnvironmentIntoStation({
      scene,
      environmentId: envId,
      stationEnvironment,
      ...(builtRoomUrl !== undefined ? { assetUrl: builtRoomUrl } : {}),
      onStatus: (status) => {
        stationEnvironment.userData["openClinXrInfinigenEnvironmentStatus"] = status;
      },
    });
  }

  // Env glTF container for factory-produced world assets.
  const gltfEnvContainer = new Group();
  gltfEnvContainer.name = `${prefix}.case-env-gltf-container`;
  gltfEnvContainer.userData["openClinXrGltfEnvHandoff"] = floor.userData["caseDerivedVirtualEnvGltfHandoff"];
  gltfEnvContainer.userData["producedManifestPath"] = floor.userData["caseDerivedVirtualEnvGltfHandoff"]?.producedManifestPath;
  gltfEnvContainer.userData["producedGltfUrl"] = floor.userData["caseDerivedVirtualEnvGltfHandoff"]?.producedGltfUrl;
  gltfEnvContainer.userData["openClinXrLaunchTestPolicy"] =
    "virtual env world launched in player (props + gltf handoff + authoring vet from case); experience via dev server + station select";

  if (hideRoomForCleanCapture()) {
    gltfEnvContainer.visible = false;
    gltfEnvContainer.userData["openClinXrComparatorVisibilityPolicy"] = "hidden_for_clean_humanoid_source_comparator_capture";
  }
  scene.add(gltfEnvContainer);

  // Load produced/stub env glTF into the container when available.
  const gltfUrlForActualLoad =
    floor.userData["caseDerivedVirtualEnvGltfHandoff"]?.producedGltfUrl ||
    floor.userData["caseDerivedVirtualEnvGltfHandoff"]?.gltfAssetUrl;

  if (gltfUrlForActualLoad && !hideRoomForCleanCapture()) {
    try {
      const loader = new GLTFLoader();
      loader.load(
        gltfUrlForActualLoad,
        (gltf: GLTF) => {
          gltfEnvContainer.add(gltf.scene);
          gltf.scene.userData["loadedFromFactoryCaseEnv"] = true;
          gltf.scene.userData["cuesFromGenDrive"] = "emotionTimeline / runtimeExecutionHints from case spec";

          // Deeper visual cue from drive (tint/scale on env gltf or props from emotion in launched player world).
          try {
            const cue =
              bundle.scenarioId === "peds_asthma_parent_anxiety_v1"
                ? "anxious_parent"
                : bundle.scenarioId === "ed_chest_pain_priority_v1"
                  ? "urgent"
                  : null;
            if (cue) {
              gltf.scene.traverse((obj: Object3D) => {
                if (obj instanceof Mesh && obj.material) {
                  const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
                  if (mat && mat.emissive !== undefined) {
                    mat.emissive = new Color(
                      cue.includes("anx") || cue.includes("urgent") ? 0x1e3a5f : 0x000000,
                    );
                    mat.emissiveIntensity = 0.12;
                  }
                }
              });
              gltf.scene.userData["deeperVisualCueApplied"] = { cue, atLoad: true, source: "drive fromEmotion" };
            }
          } catch {
            // Non-fatal visual cue.
          }
        },
        undefined,
        (err: unknown) => {
          gltfEnvContainer.userData["actualGltfLoadError"] = err instanceof Error ? err.message : String(err);
          // world remains valid via the three props (exam_table etc) + container
        },
      );
    } catch (e) {
      gltfEnvContainer.userData["actualGltfLoadSetupError"] = String(e);
    }
  }

  if (!hideRoomForCleanCapture()) {
    // Room walls/floor: mountStationEnvironmentForRuntime; buildStationEnvironment is parametric fallback.
    addPackageScenarioSpecificClinicalSetDressing(assetLoadingContext(), scene, theme);
  }

  // Scenario mismatch panel
  if (selectedScenarioRuntimeMismatch()) {
    // main.ts supplies its own 1-argument wrapper, which passes the REAL clinical panel
    // context. An earlier version of this extraction built a throwaway { evidenceStore:
    // new Map() } here, which would have sent this panel's evidence nowhere.
    const clinicalPanelCtx = assetLoadingContext().clinicalPanel();
    const mismatchPanel = createReadableVrTextPanel(
      clinicalPanelCtx,
      {
        name: `${prefix}.scenario-specific-3d-pending-panel`,
        title: `${stationContextForScenario({ scenarioId: bundle.scenarioId, bundleMismatch: true, scenario: resolvedScenario?.() }).title} 3D Pending`,
        lines: [
          "Scenario-specific 3D bundle is not loaded yet.",
          `Selected: ${scenarioId()}`,
          `Fallback bundle hidden: ${bundle.scenarioId}`,
          "Use factory materialization before realism review.",
        ],
        widthMeters: 2.8,
        heightMeters: 0.92,
        background: "#fff8e5",
        accent: "#d97706",
      },
    );
    mismatchPanel.mesh.position.set(0, 1.55, -1.25);
    mismatchPanel.mesh.userData["openClinXrScenarioMismatchPolicy"] =
      "selected_scenario_specific_3d_pending_ed_fallback_hidden_to_prevent_false_realism_evidence";
    scene.add(mismatchPanel.mesh);
  } else if (!hideRoomForCleanCapture()) {
    // U7: the panel reads the one resolved case; a resolved authored case
    // over the built-in bundle is a placeholder mismatch even when the
    // bundle's stamped scenarioId matches the requested id.
    addScenarioExpectationPanel(scene, stationContextForScenario({
      scenarioId: bundle.scenarioId,
      scenario: resolvedScenario?.(),
      bundleMismatch: bundlePlaceholderMismatch?.() ?? false,
    }));
  }

  // Environment shell
  const environmentShell = new Group();
  environmentShell.name = iwsdkStationSceneObjects.environmentShell;

  if (selectedScenarioRuntimeMismatch()) {
    environmentShell.visible = false;
    environmentShell.userData["openClinXrDynamicScenePolicy"] = "hidden_because_selected_scenario_specific_3d_bundle_missing";
  } else if (shouldPackageSuppressGeneratedEnvironmentShell(bundle.environment, (asset: EncounterRuntimeAsset) => {
      // Inline the placeholder check logic from the app
      const scenarioSlug = bundle.scenarioId.replaceAll("_", "-");
      const normalizedSource = `${asset.blob.blobName} ${asset.blob.url ?? ""}`.toLowerCase();
      if (!normalizedSource.includes(bundle.scenarioId.toLowerCase()) &&
          !normalizedSource.includes(scenarioSlug.toLowerCase())) {
        return true;
      }
      return false;
    })) {
    environmentShell.visible = false;
    environmentShell.userData["openClinXrDynamicScenePolicy"] = "suppressed_mismatched_placeholder_environment_for_case_defined_scene_manifest";
  } else if (hideRoomForCleanCapture()) {
    environmentShell.visible = false;
    environmentShell.userData["openClinXrComparatorVisibilityPolicy"] = "hidden_for_clean_humanoid_source_comparator_capture";
  }
  // actorPoseReviewCapture not in scope for this phase
  scene.add(environmentShell);

  // F4: the built room already loaded into the station shell above; loading
  // it again into this shell would double it at the origin.
  if (builtRoomUrl === undefined) {
    loadPackageGeneratedEnvironmentIntoSceneSlot(assetLoadingContext(), environmentShell, {
      assetPath: resolveEmulatorRuntimeAssetUrl(bundle.environment),
      assetId: bundle.environment.assetId,
      objectName: runtimeGeneratedSceneObjectName(bundle.environment),
    });
  }

  // Bed
  const bed = new Mesh(
    new BoxGeometry(2.35, 0.24, 0.92),
    new MeshStandardMaterial({ color: 0xd9dde3, roughness: 0.65 }),
  );
  bed.name = iwsdkStationSceneObjects.bed;
  bed.position.set(-0.42, 0.42, -0.08);

  if (selectedScenarioRuntimeMismatch()) {
    bed.visible = false;
    bed.userData["openClinXrDynamicScenePolicy"] = "hidden_because_selected_scenario_specific_3d_bundle_missing";
  } else if (isDynamicGeneratedEncounterSceneMode()) {
    bed.visible = false;
    bed.userData["openClinXrDynamicScenePolicy"] = "hidden_when_scene_manifest_and_generated_environment_supply_encounter_context";
  } else if (hideRoomForCleanCapture()) {
    bed.visible = false;
    bed.userData["openClinXrComparatorVisibilityPolicy"] = "hidden_for_clean_humanoid_source_comparator_capture";
  }
  // actorPoseReviewCapture not in scope for this phase
  scene.add(bed);

  // Monitor
  const monitor = new Mesh(
    new BoxGeometry(0.8, 0.55, 0.08),
    new MeshStandardMaterial({ color: 0x203040, emissive: 0x0b3d2e }),
  );
  monitor.name = iwsdkStationSceneObjects.monitor;
  monitor.position.set(1.7, 1.45, -0.65);

  if (selectedScenarioRuntimeMismatch()) {
    monitor.visible = false;
    monitor.userData["openClinXrDynamicScenePolicy"] = "hidden_because_selected_scenario_specific_3d_bundle_missing";
  } else if (isDynamicGeneratedEncounterSceneMode()) {
    monitor.visible = false;
    monitor.userData["openClinXrDynamicScenePolicy"] = "hidden_when_scene_manifest_and_generated_environment_supply_encounter_context";
  } else if (hideRoomForCleanCapture()) {
    monitor.visible = false;
    monitor.userData["openClinXrComparatorVisibilityPolicy"] = "hidden_for_clean_humanoid_source_comparator_capture";
  }
  // actorPoseReviewCapture not in scope for this phase
  scene.add(monitor);

  // #186 — roles owned by shell fixtures suppress dual roomProp / equipment meshes.
  const fixtureOwnedRoles = Array.isArray(stationEnvironment.userData["fixtureOwnedRoles"])
    ? (stationEnvironment.userData["fixtureOwnedRoles"] as string[])
    : [];

  return {
    stationEnvironment,
    floor,
    gltfEnvContainer,
    environmentShell,
    bed,
    monitor,
    fixtureOwnedRoles,
  };
}
