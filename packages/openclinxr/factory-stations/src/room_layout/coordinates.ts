/**
 * LAY2 — the ONE mapping between plan coordinates and room GLB / runtime
 * coordinates. Every other module (room_chain door offset, planner door
 * search, REST placement serving, runtime mounts) calls here; nobody else
 * repeats this arithmetic.
 *
 * PLAN coordinates (LAY1, room_layout/plan.ts): metres from the north-west
 * corner of the interior, x east, z south. Door on the south wall,
 * hingeX = west edge of the opening in plan x. Rotation 0 = front (local
 * +z) faces south (plan +z). Support head end is the west end of the
 * footprint at the planner's default rotation.
 *
 * GLB coordinates (the built room file): metres, interior centred near the
 * origin, x east, y up, z = −(Blender y). The door wall (recipe doorWall
 * "+y" in Blender) is the glTF −z wall, which is the plan's south wall.
 * Extract centring shifts the interior centre off the GLB origin by a
 * measured amount (z +0.08 m in every chain room measured 2026-12-26 — see
 * glb-frame.ts), so absolute GLB<->plan work always goes through a measured
 * frame, never an assumed centre.
 *
 * RUNTIME coordinates (three.js world in ui-xr): the parametric shell's
 * floor centre sits at z = −descriptorDepth/2 + 0.95 (the doorway offset in
 * xr-station's parametricShellFloorCenterZ), and the loaded room GLB is
 * re-centred by its own AABB centre onto that floor centre X/Z
 * (positionInfinigenRoom). So a plan point lands at runtime x/z =
 * floorCentre + (interiorCentre − allCentre) + roomLocal, where roomLocal
 * is the centre-relative plan point below.
 *
 * Head/front axes of the shipped support/equipment GLBs, recorded once
 * here from renders (store lay2/glb-*.png, 2026-12-26) and vertex heights:
 * - bed: head (tall headboard + pillow) at glTF +x (maxY 1.047 at +x end,
 *   0.812 at −x end)
 * - stretcher: head (tall push-handle end) at glTF −z (maxY 0.914 at −z
 *   end, 0.771 at +z end)
 * - exam_table: head (raised backrest) at glTF −x (maxY 0.909 at −x end)
 * - chair: front (seat faces away from backrest) at glTF +z (backrest tall
 *   at −z edge)
 * - bedside-monitor / ecg-cart: screen/front at glTF +z (renders)
 * - iv-pole: pump screen at glTF +z side
 * room-layout-measure.ts (tools) attaches these beside the measured sizes
 * it reads from the same GLBs; this table is the one literal record.
 */
import { STANDARD_ROOM_SIZES } from "./working-space.js";

export type PlanPoint = { x: number; z: number };
export type RoomSizeM = { widthM: number; depthM: number };

/** Signed local axis of interest in a GLB's own frame. */
export type LocalAxis = "+x" | "-x" | "+z" | "-z";
export type SupportKind = "bed" | "stretcher" | "exam_table";

/** Support GLB head-end local axis, by support kind (renders + heights above). */
export const SUPPORT_HEAD_LOCAL_AXIS: Readonly<Record<SupportKind, "+x" | "-x" | "+z" | "-z">> = {
  bed: "+x",
  stretcher: "-z",
  exam_table: "-x",
};

/** Front local axis by plan item key (chair + floor equipment GLBs). */
export const ITEM_FRONT_LOCAL_AXIS: Readonly<Record<string, "+x" | "-x" | "+z" | "-z">> = {
  chair: "+z",
  "bedside-monitor": "+z",
  "ecg-cart": "+z",
  "iv-pole": "+z",
};

/** Shipped support/chair GLB file names under xr-assets/medical-equipment/ (the measured-size GLBs). */
export const SUPPORT_GLB_FILE: Readonly<Record<SupportKind, string>> = {
  bed: "hospital-bed-sketchfab-ccby.glb",
  stretcher: "stretcher-sketchfab-ccby.glb",
  exam_table: "exam-table-sketchfab-ccby.glb",
};
export const CHAIR_GLB_FILE = "clinic-chair-kenney-cc0.glb";

/** Deck top (mattress/deck surface) in metres, measured from each support GLB. */
export const SUPPORT_DECK_TOP_M: Readonly<Record<SupportKind, number>> = {
  // Blanket and mattress surface under the body in hospital-bed-sketchfab-ccby.glb
  // (0.583-0.594 along the length). The node's max-Y, 0.659, is the pillow top.
  bed: 0.59,
  // Provenance deck of stretcher-sketchfab-ccby.glb; the value the built
  // stretcher mount already stamps (xr-station-room built branch).
  stretcher: 0.725,
  // Flat cushion top region of exam-table-sketchfab-ccby.glb (by-x maxY
  // quintiles 0.824–0.841 over the flat section; backrest rises above it).
  exam_table: 0.83,
};

/**
 * Infinigen pinned-cutter margin: the door centre must stay at least this
 * many metres from each end of the outer wall segment. From Infinigen's
 * constants (segment_margin 1.4 → door_margin + door_width/2 = 0.70,
 * independent of door width) and the pinned cutter in
 * run_fixed_footprint.py. Outer segment ends sit wall_thickness/2 = 0.11 m
 * beyond the interior corners (ROOM_GENERATE_WALL_THICKNESS_M).
 */
export const DOOR_CUTTER_MARGIN_M = 0.7;
export const WALL_THICKNESS_M = 0.22;

/** Centre-relative room-local coordinates of a plan point (interior centre = origin). */
export function planToRoomLocal(point: PlanPoint, room: RoomSizeM): PlanPoint {
  return { x: point.x - room.widthM / 2, z: room.depthM / 2 - point.z };
}

/** Measured GLB frame: where the interior centre and the whole-GLB AABB centre sit in GLB coords. */
export type RoomGlbFrame = {
  interiorCentreGlb: PlanPoint;
  allCentreGlb: PlanPoint;
};

/**
 * Plan point → runtime world x/z. `descriptorDepthM` is the parametric
 * shell descriptor depth for the environment (the runtime positions the
 * room GLB by that shell's floor centre, not by the built room's depth).
 */
export function planToRuntime(
  point: PlanPoint,
  room: RoomSizeM,
  frame: RoomGlbFrame,
  descriptorDepthM: number,
): PlanPoint {
  const local = planToRoomLocal(point, room);
  const floorCentreZ = -descriptorDepthM / 2 + 0.95;
  return {
    x: local.x + (frame.interiorCentreGlb.x - frame.allCentreGlb.x),
    z: floorCentreZ + (frame.interiorCentreGlb.z - frame.allCentreGlb.z) + local.z,
  };
}

/** Plan point → absolute GLB coordinates (for measuring a built GLB against the plan). */
export function planToGlb(point: PlanPoint, room: RoomSizeM, frame: RoomGlbFrame): PlanPoint {
  const local = planToRoomLocal(point, room);
  return { x: local.x + frame.interiorCentreGlb.x, z: local.z + frame.interiorCentreGlb.z };
}

/** True when (widthM, depthM) is one of the plan's standard sizes. */
export function isStandardRoomSize(widthM: number, depthM: number): boolean {
  return STANDARD_ROOM_SIZES.some(
    (size) => Math.abs(size.widthM - widthM) < 1e-9 && Math.abs(size.depthM - depthM) < 1e-9,
  );
}

/**
 * Plain refusal sentence when a planned door cannot be built, else null.
 * Two rules, both from the wall the door must stay inside: the opening must
 * lie within the interior width, and its centre must keep the Infinigen
 * cutter margin from both outer corners or generation refuses it deep in
 * the bake — rejected here in plain words instead.
 */
export function plannedDoorRefusal(
  door: { hingeX: number; widthM: number },
  roomWidthM: number,
): string | null {
  if (!Number.isFinite(door.hingeX) || !Number.isFinite(door.widthM) || door.widthM <= 0) {
    return "The planned door position is not a number — plan the room again.";
  }
  if (door.hingeX < 0 || door.hingeX + door.widthM > roomWidthM + 1e-9) {
    return "The planned door leaves the south wall — its opening must lie fully inside the room width.";
  }
  const centre = door.hingeX + door.widthM / 2;
  const minCentre = DOOR_CUTTER_MARGIN_M - WALL_THICKNESS_M / 2;
  const maxCentre = roomWidthM - minCentre;
  if (centre < minCentre - 1e-9 || centre > maxCentre + 1e-9) {
    return "The planned door is too close to a corner of the south wall — move it away from the corners.";
  }
  return null;
}

/**
 * Recipe wallOffsetM (Blender +x metres from the room centre along the
 * door wall) for a planned door. Blender x = glTF x and the interior
 * centre x is the GLB origin in x for door-on-z-wall rooms (measured), so
 * the offset is the plan centre minus half the interior width.
 */
export function plannedDoorWallOffsetM(door: { hingeX: number; widthM: number }, roomWidthM: number): number {
  return door.hingeX + door.widthM / 2 - roomWidthM / 2;
}

/** Rotate a plan vector by rotationDeg in plan (x east, z south) terms — the planner's own convention. */
export function rotatePlanVector(u: number, v: number, rotationDeg: number): PlanPoint {
  const rot = ((rotationDeg % 360) + 360) % 360;
  if (rot === 90) return { x: -v, z: u };
  if (rot === 180) return { x: -u, z: -v };
  if (rot === 270) return { x: v, z: -u };
  return { x: u, z: v };
}

/** Plan vector → runtime world direction (x east stays +X; plan south (+z) is runtime −Z). */
export function planDirectionToRuntime(dir: PlanPoint): PlanPoint {
  return { x: dir.x, z: -dir.z };
}

/** Plan front direction (local +z at rotationDeg) as a runtime direction. */
export function planFrontDirectionRuntime(rotationDeg: number): PlanPoint {
  return planDirectionToRuntime(rotatePlanVector(0, 1, rotationDeg));
}

/**
 * Plan head-end direction as a runtime direction. The planner puts the
 * support's length east–west with its head at the west end at its default
 * rotation (0 when the GLB length is local x, 90 when it is local z);
 * faculty rotation turns the item rigidly from there.
 */
export function planHeadDirectionRuntime(rotationDeg: number, localW: number, localD: number): PlanPoint {
  const defaultRotationDeg = localD > localW ? 90 : 0;
  const diff = rotationDeg - defaultRotationDeg;
  return planDirectionToRuntime(rotatePlanVector(-1, 0, diff));
}

/** three.js yaw (rotation.y) that turns a GLB local axis onto a runtime XZ direction. */
export function yawForLocalAxis(axis: "+x" | "-x" | "+z" | "-z", target: PlanPoint): number {
  // Ry(θ): +x → (cosθ, −sinθ), +z → (sinθ, cosθ) in (X, Z).
  switch (axis) {
    case "+x": return Math.atan2(-target.z, target.x);
    case "-x": return Math.atan2(target.z, -target.x);
    case "+z": return Math.atan2(target.x, target.z);
    case "-z": return Math.atan2(-target.x, -target.z);
  }
}

/** three.js yaw whose actor forward (sinθ, cosθ) points along a runtime direction. */
export function headingForDirection(dir: PlanPoint): number {
  return Math.atan2(dir.x, dir.z);
}

/**
 * Supine patient heading for a runtime head direction. The posed humanoid's
 * head is its local −X (the exam-surface convention: heading −π/2 turns
 * head −X to world −Z), so heading θ puts the head at (−cosθ, sinθ).
 */
export function supineHeadingForHeadDirection(headRuntimeDir: PlanPoint): number {
  return Math.atan2(headRuntimeDir.z, -headRuntimeDir.x);
}

/**
 * The whole mapping as one published name (the package export ceiling
 * counts names; consumers destructure what they need). Internal callers
 * import the functions above directly.
 */
export const roomLayoutCoordinates = {
  planToRoomLocal,
  planToRuntime,
  planToGlb,
  isStandardRoomSize,
  plannedDoorRefusal,
  plannedDoorWallOffsetM,
  rotatePlanVector,
  planDirectionToRuntime,
  planFrontDirectionRuntime,
  planHeadDirectionRuntime,
  yawForLocalAxis,
  headingForDirection,
  supineHeadingForHeadDirection,
  SUPPORT_HEAD_LOCAL_AXIS,
  ITEM_FRONT_LOCAL_AXIS,
  SUPPORT_DECK_TOP_M,
  SUPPORT_GLB_FILE,
  CHAIR_GLB_FILE,
};
