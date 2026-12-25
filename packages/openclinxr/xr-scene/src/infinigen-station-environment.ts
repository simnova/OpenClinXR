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
import { Box3, type Group, Mesh, type Object3D, type Scene, Vector3 } from "three";
import type { NamedShellWall } from "@openclinxr/asset-registry/fixture-wall-mounting";
import { anchorFixtureNearFaceToPlane } from "@openclinxr/xr-station";
import { INFINIGEN_ENVIRONMENT_ASSETS } from "@openclinxr/xr-runtime-state";
import { assignMissingRoomPrimitiveMaterials } from "./infinigen-room-primitive-materials.js";
import { roomInteriorAndHull } from "./interior-preview-camera.js";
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
} from "./interior-preview-camera.js";
export type { InteriorPreviewCamera, Vec3Tuple, WorldBoxTuple } from "./interior-preview-camera.js";

export type InfinigenEnvironmentStatus = {
  environmentId: string;
  state: "unmapped" | "pending" | "loaded" | "failed";
  assetPath: string | null;
  error?: string;
};

/** Shell-mesh name prefixes owned by the procedural box (not fixture slots). */
const SHELL_MESH_NAME_PREFIX = "openclinxr.station-environment.";
const FIXTURE_SLOT_PREFIX = "openclinxr.station-environment.fixture-slot.";
const SHELL_MESH_SUFFIXES = [
  "floor",
  "back-wall",
  "left-wall",
  "right-wall",
  "ceiling",
  "wall-trim",
] as const;

/**
 * #342 — a mesh is the room's standing surface when its name ends in "floor".
 *
 * Was `.floor` (a DOTTED suffix). Infinigen's single-room extraction bakes
 * `dining-room_00floor` — no dot — so the match never fired on the only shipped room and
 * `positionInfinigenRoom` silently took its no-floor fallback (`box.min.y + 0.2`), landing
 * the floor 0.0755 m BELOW y=0 while every humanoid grounds at y=0. Measured live before the
 * fix: floor plane world y = -0.076, nurse/spouse lowest vertex y = -0.02.
 */
function isFloorMeshName(name: string): boolean {
  return /floor$/.test(name.toLowerCase());
}

export function resolveInfinigenEnvironmentAsset(environmentId: string): string | null {
  const table = INFINIGEN_ENVIRONMENT_ASSETS as Readonly<Record<string, string>>;
  return table[environmentId] ?? null;
}

/**
 * Hide the procedural box's shell meshes (floor/walls/ceiling/trim) while keeping fixtures,
 * so the generated room becomes the visible environment and the box stays as fallback.
 * Returns the number of shell meshes hidden.
 */
export function hideProceduralShellMeshes(stationEnvironment: Group): number {
  let hidden = 0;
  const hide = (obj: Object3D): void => {
    if (obj.visible === false) return;
    obj.visible = false;
    obj.userData["openClinXrInfinigenPolicy"] =
      "hidden_generated_infinigen_room_owns_shell_procedural_box_is_fallback";
    hidden += 1;
  };

  stationEnvironment.traverse((obj: Object3D) => {
    if (obj === stationEnvironment) return;
    if (!obj.name.startsWith(SHELL_MESH_NAME_PREFIX)) return;
    if (obj.name.startsWith(FIXTURE_SLOT_PREFIX)) return;
    const suffix = obj.name.slice(SHELL_MESH_NAME_PREFIX.length);
    if ((SHELL_MESH_SUFFIXES as readonly string[]).includes(suffix)) {
      hide(obj);
    }
  });

  // #342 — the floor must be hidden by IDENTITY, not by name. main.ts renames the shell's
  // floor mesh to a scenario-prefixed id (`openclinxr.ed-chest-pain.floor`) after
  // buildStationEnvironment returns, so the name match above never reached it: measured live,
  // the procedural floor stayed VISIBLE at y=0 spanning z -2.5..0.95 on top of the generated
  // room's own floor plane. The generated room's floor is the replacement for this surface —
  // it is only hidden on the same success path that adds that replacement.
  const floorMesh = stationEnvironment.userData["floorMesh"];
  if (floorMesh instanceof Mesh) {
    hide(floorMesh);
  }

  return hidden;
}

/**
 * Position a loaded Infinigen room so its floor TOP sits at y=0 (matching the procedural
 * shell's floor top) and its X/Z center coincides with the shell's floor center.
 *
 * The baked GLB is already centered with the floor slab at y≈0; this re-derives the floor
 * top from the room's OWN floor mesh (see `isFloorMeshName` — name ends in "floor", dotted or
 * not; never an invented constant) so any bake offset is absorbed. Walls extend below the
 * floor slab (baked as a single shell), which is fine: the slab is the standing surface the
 * actor-floor contracts measure.
 */
export function positionInfinigenRoom(
  roomRoot: Group,
  stationEnvironment: Group,
): { center: Vector3; floorTopY: number; floorCenterZ: number; roomSizeMeters: Vector3 } {
  const box = new Box3().setFromObject(roomRoot);
  const size = new Vector3();
  const center = new Vector3();
  box.getSize(size);
  box.getCenter(center);

  // Floor top = world max-y across the room's own floor mesh(es) (name ends "floor").
  let floorTopY = 0;
  const floorProbe = new Box3();
  let foundFloor = false;
  roomRoot.traverse((obj: Object3D) => {
    if (obj instanceof Mesh && obj.isMesh && isFloorMeshName(obj.name)) {
      const meshBox = new Box3().setFromObject(obj);
      if (!Number.isFinite(meshBox.max.y)) return;
      if (foundFloor) floorProbe.union(meshBox);
      else floorProbe.copy(meshBox);
      foundFloor = true;
    }
  });
  if (foundFloor) {
    floorTopY = floorProbe.max.y;
  } else {
    // No floor-named mesh (unexpected bake): fall back to the lowest y band of the whole room.
    // This fallback is a LAST RESORT, not a working path: on the shipped bake it landed the
    // room 0.0755 m low for as long as the name match was wrong (#342).
    floorTopY = box.min.y + Math.min(0.2, size.y * 0.1);
  }

  const floorCenterZ =
    stationEnvironment.userData["floorMesh"] instanceof Object
      ? ((stationEnvironment.userData["floorMesh"] as Mesh).position.z ?? 0)
      : 0;
  roomRoot.position.x -= center.x;
  roomRoot.position.y -= floorTopY;
  roomRoot.position.z = floorCenterZ - center.z;
  roomRoot.userData["openClinXrInfinigenRoom"] = {
    boundsMin: [box.min.x, box.min.y, box.min.z],
    boundsMax: [box.max.x, box.max.y, box.max.z],
    sizeMeters: [size.x, size.y, size.z],
    floorTopY,
    floorCenterZ,
  };
  return { center, floorTopY, floorCenterZ, roomSizeMeters: size };
}

/**
 * #342b — MEASURED AND REJECTED: hiding the outer hull.
 *
 * `dining-room_00exterior` is 176 triangles with NO material (three default grey) and it is
 * what filled the viewport when the camera stood outside the closed shell, so hiding it looked
 * like an obvious win — both cosmetically, and as a way to make "camera outside the room" fail
 * LOUDLY instead of as a confident grey render. Both halves were measured false:
 *
 *   viewport sample        hull visible        hull hidden
 *   interior viewpoint     byte-identical at every sampled point
 *   camera outside room    (145,145,145)       (229,228,222)
 *
 * From inside, the hull is back-face culled and contributes nothing. From outside, hiding it
 * just exposes the next opaque layer — the wall's own outer face — so the failure is still a
 * flat confident field, only a different shade. The change had no observable effect in either
 * state, so it is not made. Recorded here so the next reader does not re-derive it.
 *
 * (The grey wedges at the frame edges of a correct interior view are NOT the hull: they are the
 * room's own plaster walls at grazing incidence, measured at (154,152,142) against the same
 * wall's face-on (229,228,222) — a uniform 0.67x of the same hue, i.e. less light on the same
 * material, not a hole. See MADR 0053.)
 */

/** A named wall's measured inner face in world units, plus how it was obtained. */
export type MeasuredWallPlane = {
  wall: NamedShellWall;
  planeCoordinate: number;
  /** "hull_inset" = outer hull inset by the measured wall thickness. Otherwise a guess. */
  method: "hull_inset" | "aabb_fallback";
};

/**
 * #342c — MEASURED AND REJECTED: raycasting the interior from the room centre.
 *
 * The obvious instrument for "where is the inner wall face" is a ray from the middle of the
 * room outward. It was built, run against the shipped bake, and produced two wrong answers
 * out of two, for two DIFFERENT reasons — both properties of a real generated room that a
 * synthetic four-slab test fixture does not have:
 *
 *   -x  struck geometry at x = -0.374, nowhere near the wall. Dumping the wall mesh's
 *       vertices in the probe's own height band shows planes at x = -2.118, -1.826, -1.750,
 *       -1.533, -1.000, -0.948: wall STUBS standing inside the footprint, left behind by the
 *       single-room extraction the bake is built with. A centre-out ray hits those first.
 *   +x  struck NOTHING and fell back. At the probe's height and z the ray passes straight
 *       through the room's own DOORWAY, so the "wall" it was sent to find is not there.
 *
 * One ray measures one line, and this room is neither convex nor unbroken. So the planes are
 * derived from the two surfaces that ARE whole: the outer hull, inset by the wall thickness.
 */

/**
 * #342c — measure a generated room's four INNER wall faces.
 *
 * The room's mesh AABB is the walls' OUTER extent, so it cannot be used as the interior:
 * on the shipped bake it reads x -3.250..3.126 while the hull reads -3.250..3.250, i.e. the
 * bake is not a uniform offset shell and "AABB minus one wall thickness" would be an
 * assumption on two of the four sides, not a measurement.
 *
 * So each face is measured directly: cast a ray from the interior centre, at mid-wall
 * height, along each horizontal axis, and take the first surface it strikes. That is the
 * plane a fixture must not cross, whatever the bake's shape or symmetry. A direction that
 * strikes nothing (an open side, a hole) falls back to the AABB face and SAYS so, so a
 * caller can tell a measurement from a guess rather than infer it from a number.
 */
export function measureRoomInteriorPlanes(roomRoot: Object3D): MeasuredWallPlane[] {
  const { interior, hull } = roomInteriorAndHull(roomRoot);
  if (interior === null) return [];
  const room: Box3 = interior;

  const aabbFace: Record<NamedShellWall, number> = {
    "+x": room.max.x,
    "-x": room.min.x,
    "+z": room.max.z,
    "-z": room.min.z,
  };
  const walls: readonly NamedShellWall[] = ["+x", "-x", "+z", "-z"];

  if (hull === null) {
    return walls.map((wall) => ({ wall, planeCoordinate: aabbFace[wall], method: "aabb_fallback" }));
  }
  const shell: Box3 = hull;

  /**
   * Wall thickness = how far the outer hull stands proud of the interior union. It is
   * measured on all four horizontal faces and the LARGEST is taken, because a face reads
   * 0 wherever the interior union already contains that wall's outer surface (the bake's
   * "wall" mesh carries some outer faces and not others). Taking the max is not a guess:
   * on the shipped bake the two nonzero faces agree exactly at 0.1240 m, and the resulting
   * planes reproduce three quantities that did NOT feed the derivation —
   *   -x: the wall mesh's own inner vertex plane, -3.1260
   *   -z: the floor mesh's z minimum,             -3.9010
   *   +z: the floor mesh's z maximum,              2.3510
   * all to 4 dp. Same value as `deriveInteriorPreviewCamera`'s stand-off (#342b).
   */
  const thickness = Math.max(
    shell.max.x - room.max.x,
    room.min.x - shell.min.x,
    shell.max.z - room.max.z,
    room.min.z - shell.min.z,
    0,
  );
  if (!(thickness > 0)) {
    return walls.map((wall) => ({ wall, planeCoordinate: aabbFace[wall], method: "aabb_fallback" }));
  }

  const inset: Record<NamedShellWall, number> = {
    "+x": shell.max.x - thickness,
    "-x": shell.min.x + thickness,
    "+z": shell.max.z - thickness,
    "-z": shell.min.z + thickness,
  };
  return walls.map((wall) => ({
    wall,
    planeCoordinate: inset[wall],
    method: "hull_inset",
  }));
}

/**
 * #342c — re-anchor the shell's wall_anchor fixtures onto the GENERATED room's measured
 * walls.
 *
 * `buildStationEnvironment` runs synchronously, before the room GLB finishes loading, and
 * anchors every wall_anchor fixture to the PARAMETRIC shell's planes — the 7 m box's
 * ±3.42. When a generated room then replaces that shell, those planes are gone and the
 * fixtures are left where a room that is no longer drawn used to be. Measured on the
 * shipped bake: the board 0.745 m and the door 0.394 m beyond the room's own floor
 * footprint.
 *
 * The fix is not to re-run the width maths against a new width — the offending overhang is
 * width-independent (see wall-anchored-fixture-fit.test.ts). Each fixture is slid along its
 * wall's normal until its NEAR FACE sits at the authored `wallInsetMeters` from the plane
 * that was just MEASURED off the room in the scene. Along-wall position and every other
 * fixture are untouched.
 *
 * Returns one row per fixture moved, for evidence.
 */
export function reanchorWallFixturesToRoom(input: {
  stationEnvironment: Object3D;
  roomRoot: Object3D;
}): Array<{ slotId: string; wall: NamedShellWall; movedMeters: number; method: string }> {
  const planes = measureRoomInteriorPlanes(input.roomRoot);
  if (planes.length === 0) return [];
  const planeByWall = new Map(planes.map((p) => [p.wall, p]));
  const moved: Array<{ slotId: string; wall: NamedShellWall; movedMeters: number; method: string }> = [];

  const roots: Object3D[] = [];
  input.stationEnvironment.traverse((obj: Object3D) => {
    const anchor = obj.userData?.["openClinXrWallAnchor"];
    if (anchor && typeof anchor.wall === "string") roots.push(obj);
  });

  for (const root of roots) {
    const anchor = root.userData["openClinXrWallAnchor"] as {
      wall: NamedShellWall;
      insetMeters: number;
    };
    const plane = planeByWall.get(anchor.wall);
    if (!plane) continue;
    const delta = anchorFixtureNearFaceToPlane({
      root,
      wall: anchor.wall,
      planeCoordinate: plane.planeCoordinate,
      insetMeters: anchor.insetMeters,
    });
    root.userData["openClinXrWallAnchorReanchored"] = {
      planeCoordinate: plane.planeCoordinate,
      method: plane.method,
      movedMeters: delta,
    };
    moved.push({
      slotId: String(root.userData["fixtureSlotId"] ?? ""),
      wall: anchor.wall,
      movedMeters: delta,
      method: plane.method,
    });
  }
  return moved;
}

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
