/**
 * #336 — Infinigen-generated station environment, selected by `environmentId`.
 *
 * Six Infinigen probe slices (#130/#135/#229/#234/#236/#271) produced evidence but no
 * consumer: `grep -rn "infinigen" apps/ui-xr/src/*.ts` was ZERO matches. This module is
 * the consumer seam — a deterministic generated room under a learner.
 *
 * Parameterisation posture (measured, #271 + #336): `wall_height` is an exact deterministic
 * gin input; absolute footprint and door placement are NOT inputs (soft objectives, sampled).
 * So the factory contract is "one reproducible room per environmentId", not "emit this exact
 * bay from the case". The shipped GLB is baked from `clinical_bay.gin` seed 0 (reproducibility
 * verified: two independent seed-0 runs produced identical floorplan footprints) with a single
 * room extracted post-process (the proven #236 technique) and centered with floor top at y=0.
 *
 * The procedural `buildStationEnvironment` box remains the FALLBACK: this loader only hides
 * the box's shell meshes (floor/walls/ceiling/trim) when its GLB actually loads; the box
 * stays visible if the environmentId is unmapped or the load fails.
 *
 * claimScope: environmentId-keyed loading of a deterministic generated Infinigen room shell
 * in the ui-xr station environment path, with the procedural box as fallback.
 * notEvidenceFor: clinical room semantics (the room is a residential-scale empty shell; clinical
 * identity comes from the parametric fixtures), Quest worn readiness, clinical validity, exact
 * dimension parameterisation of the generator, scoring validity.
 */

import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import type { Group, Scene } from "three";
import { assignMissingRoomPrimitiveMaterials } from "./infinigen-room-primitive-materials.js";

export { INFINIGEN_ENVIRONMENT_ASSETS } from "@openclinxr/xr-runtime-state";
export {
  assignMissingRoomPrimitiveMaterials,
  isGltfMissingAuthoredMaterial,
} from "./infinigen-room-primitive-materials.js";
export {
  collectActorWorldBoxes,
  collectDoorLeafWorldBoxes,
  deriveInteriorPreviewCamera,
  isDoorLeafOccluderName,
  lookRayHitsAabb,
} from "@xr-scene-lib/infinigen-room";
export type { InteriorPreviewCamera, Vec3Tuple, WorldBoxTuple } from "@xr-scene-lib/infinigen-room";

import { resolveInfinigenEnvironmentAsset } from "@xr-scene-lib/infinigen-room";
import { hideProceduralShellMeshes, positionInfinigenRoom } from "@xr-scene-lib/infinigen-room";
import { reanchorWallFixturesToRoom } from "@xr-scene-lib/infinigen-room";

export { resolveInfinigenEnvironmentAsset } from "@xr-scene-lib/infinigen-room";
export { hideProceduralShellMeshes, positionInfinigenRoom } from "@xr-scene-lib/infinigen-room";
export { measureRoomInteriorPlanes, reanchorWallFixturesToRoom, type MeasuredWallPlane } from "@xr-scene-lib/infinigen-room";

export type InfinigenEnvironmentStatus = {
  environmentId: string;
  state: "unmapped" | "pending" | "loaded" | "failed";
  assetPath: string | null;
  error?: string;
};

/**
 * Load the Infinigen room GLB for an environmentId and add it to the station environment.
 * Procedural box is the fallback: on success its shell meshes are hidden; on failure or
 * unmapped id nothing changes and the box stays visible.
 */
export function loadInfinigenEnvironmentIntoStation(input: {
  scene: Scene;
  environmentId: string;
  stationEnvironment: Group;
  /** F4: a built bundle's own room GLB URL — replaces the shipped table row. */
  assetUrl?: string | undefined;
  onStatus?: (status: InfinigenEnvironmentStatus) => void;
}): InfinigenEnvironmentStatus {
  const assetPath = input.assetUrl ?? resolveInfinigenEnvironmentAsset(input.environmentId);
  if (!assetPath) {
    const status: InfinigenEnvironmentStatus = {
      environmentId: input.environmentId,
      state: "unmapped",
      assetPath: null,
      error: `no Infinigen room baked for environmentId ${input.environmentId}`,
    };
    input.onStatus?.(status);
    return status;
  }

  const status: InfinigenEnvironmentStatus = {
    environmentId: input.environmentId,
    state: "pending",
    assetPath,
  };
  input.onStatus?.(status);

  const loader = new GLTFLoader();
  try {
    loader.load(
      assetPath,
      (gltf) => {
        const roomRoot = gltf.scene;
        roomRoot.name = "openclinxr.station-environment.infinigen-room";
        roomRoot.userData["openClinXrEnvironmentSource"] = "infinigen-generated-room";
        roomRoot.userData["openClinXrEnvironmentId"] = input.environmentId;
        roomRoot.userData["openClinXrInfinigenPolicy"] =
          "generated_room_loaded_by_environmentId_procedural_box_is_fallback";
        // #534 — material-less wall prims → black void; assign plaster-derived dielectric at load.
        const assignedMaterials = assignMissingRoomPrimitiveMaterials(roomRoot);
        roomRoot.userData["openClinXrAssignedRoomPrimitiveMaterials"] = assignedMaterials;
        const placement = positionInfinigenRoom(roomRoot, input.stationEnvironment);
        const hiddenShellMeshes = hideProceduralShellMeshes(input.stationEnvironment);
        roomRoot.userData["openClinXrInfinigenPlacement"] = placement;
        roomRoot.userData["openClinXrHiddenShellMeshes"] = hiddenShellMeshes;
        input.stationEnvironment.add(roomRoot);
        // #342c — the fixtures were anchored to the PARAMETRIC box's walls at build time,
        // synchronously, before this GLB existed. Those walls have just been hidden, so
        // re-anchor to the walls that are now actually in the scene. Same success path as
        // hideProceduralShellMeshes for the same reason: whoever hides the old room owns
        // moving what was mounted on it.
        const reanchored = reanchorWallFixturesToRoom({
          stationEnvironment: input.stationEnvironment,
          roomRoot,
        });
        roomRoot.userData["openClinXrReanchoredFixtures"] = reanchored;
        const loaded: InfinigenEnvironmentStatus = {
          environmentId: input.environmentId,
          state: "loaded",
          assetPath,
        };
        input.onStatus?.(loaded);
      },
      undefined,
      (error) => {
        const failed: InfinigenEnvironmentStatus = {
          environmentId: input.environmentId,
          state: "failed",
          assetPath,
          error: error instanceof Error ? error.message : String(error),
        };
        input.onStatus?.(failed);
      },
    );
  } catch (error) {
    // Synchronous throw (e.g. unresolvable asset URL in a non-browser environment) is also a
    // failure — the procedural box stays visible as the fallback.
    const failed: InfinigenEnvironmentStatus = {
      environmentId: input.environmentId,
      state: "failed",
      assetPath,
      error: error instanceof Error ? error.message : String(error),
    };
    input.onStatus?.(failed);
  }

  return status;
}
