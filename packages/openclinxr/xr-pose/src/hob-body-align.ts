/**
 * Supine body lift / head-align / plant hold (#150/#153/#171).
 * Split from supine-deck-plant.ts for the zone line budget.
 */

import { Box3, Mesh, type Object3D, Vector3 } from "three";
import { measureSeatClearanceMeters } from "./hob-contact-metrics.js";

/**
 * Bind-pose mesh AABB minY — raw position attribute × matrixWorld, the SAME instrument the
 * plant contract reads (`computeMeshBounds` in camera-fit-to-bounds.ts). Not the skinned
 * vertex surface: `Box3.setFromObject` on a SkinnedMesh uses `SkinnedMesh.boundingBox`,
 * which is computed from skinned `getVertexPosition` and therefore reads the DEFORMED body.
 * The contract grades the unskinned geometry, so the plant's float correction must too.
 */
function readBindPoseMeshMinY(humanoidRoot: Object3D): number | null {
  humanoidRoot.updateMatrixWorld?.(true);
  let minY: number | null = null;
  const point = new Vector3();
  humanoidRoot.traverse((object) => {
    if (!(object instanceof Mesh)) return;
    const position = object.geometry.getAttribute("position");
    if (!position) return;
    for (let i = 0; i < position.count; i += 1) {
      point.fromBufferAttribute(position, i).applyMatrix4(object.matrixWorld);
      if (minY === null || point.y < minY) minY = point.y;
    }
  });
  return minY;
}

/**
 * Raise the root if skinned world AABB minY is below deckTop + minClearance.
 * Prevents an inclined tip from leaving extremities 10cm+ through the seat plane
 * (same instrument family as #150's skinnedWorldAabb clearance).
 */
export function liftSupineBodyAboveDeck(
  humanoidRoot: Object3D,
  deckTopWorldY: number,
  minClearanceMeters = -0.02,
): number {
  humanoidRoot.updateMatrixWorld?.(true);
  humanoidRoot.traverse((object) => {
    const skinned = object as Object3D & {
      isSkinnedMesh?: boolean;
      skeleton?: { update?: () => void };
    };
    if (skinned.isSkinnedMesh) skinned.skeleton?.update?.();
  });
  const box = new Box3();
  let any = false;
  humanoidRoot.traverse((object) => {
    const skinned = object as Object3D & { isSkinnedMesh?: boolean };
    if (!skinned.isSkinnedMesh) return;
    const meshBox = new Box3().setFromObject(object);
    if (meshBox.isEmpty()) return;
    if (!any) {
      box.copy(meshBox);
      any = true;
    } else {
      box.union(meshBox);
    }
  });
  if (!any || !Number.isFinite(box.min.y)) return 0;
  const target = deckTopWorldY + minClearanceMeters;
  if (box.min.y >= target - 1e-4) return 0;
  const delta = target - box.min.y;
  humanoidRoot.position.y += delta;
  humanoidRoot.updateMatrixWorld?.(true);
  humanoidRoot.userData["openClinXrSupineSinkLiftMeters"] = delta;
  return delta;
}

/**
 * Lower the root when the bind-pose mesh AABB minY floats above deckTop + maxClearance.
 * Complements liftSupineBodyAboveDeck (skinned, closes sink) — this closes the bind-pose
 * float the contract grades.
 *
 * #494: the contact-bone plant anchors to bones that are rig-specific. On the MPFB2 recast
 * the retained spine bind rotations put the lowest contact bone ~0.3 m BEHIND the back
 * surface, so the plant leaves the recast body ~0.56 m off the deck. Settling to the
 * bind-pose surface closes the float without moving the Anny control — its +16 mm rest sits
 * below the 20 mm clearance this targets.
 */
export function lowerSupineBodyOntoDeck(
  humanoidRoot: Object3D,
  deckTopWorldY: number,
  maxClearanceMeters = 0.02,
): number {
  const minY = readBindPoseMeshMinY(humanoidRoot);
  if (minY === null) return 0;
  const target = deckTopWorldY + maxClearanceMeters;
  if (minY <= target + 1e-4) return 0;
  const delta = target - minY;
  humanoidRoot.position.y += delta;
  humanoidRoot.updateMatrixWorld?.(true);
  humanoidRoot.userData["openClinXrSupineFloatSettleMeters"] = delta;
  return delta;
}

/**
 * Close the FLOAT side of the deck contact with the SKINNED instrument the #620 contract
 * grades. The flat path's lowerSupineBodyOntoDeck settles the BIND-pose surface (#494), which
 * cannot see skinned deformation; the inclined path (#171) closed only SINKING (bounded seat
 * lift), so a 30° ED patient sat 0.221 m above the deck while penetration read 0 and every
 * #150 clause passed. Lower the root until the lowest skinned vertex rests on the deck top.
 * Samples at the contract instrument's density (count/4000) so the landing is measured where
 * the contract reads it. Never raises — the lift side owns the back-gap trade (#171).
 */
export function settleSupineFloatOntoDeck(
  humanoidRoot: Object3D,
  deckTopWorldY: number,
  restClearanceMeters = 0.02,
): number {
  const clearance = measureSeatClearanceMeters(humanoidRoot, deckTopWorldY, 4000);
  const excess = clearance - restClearanceMeters;
  if (!Number.isFinite(excess) || excess <= 1e-4) return 0;
  humanoidRoot.position.y -= excess;
  humanoidRoot.updateMatrixWorld?.(true);
  humanoidRoot.userData["openClinXrSupineFloatSettleSkinnedMeters"] = excess;
  return excess;
}

/**
 * Shift root XZ so the head bone sits on the pillow rest point (staging, not anatomy).
 * Call after centerSupineBodyOnDeck; re-plant Y afterwards.
 */
export function alignSupineHeadToPillow(
  humanoidRoot: Object3D,
  pillowWorld: { x: number; z: number },
): { deltaX: number; deltaZ: number } {
  const full = alignSupineHeadToPillowWorld(humanoidRoot, {
    x: pillowWorld.x,
    y: readHeadWorld(humanoidRoot)?.y ?? 0,
    z: pillowWorld.z,
  });
  return { deltaX: full.deltaX, deltaZ: full.deltaZ };
}

/**
 * Match head bone to the live pillow in world XYZ (#171 inclined HOB).
 * XZ-only left the head ~0.3–0.4 m above a raised pillow after tip + sink lift.
 */
export function alignSupineHeadToPillowWorld(
  humanoidRoot: Object3D,
  pillowWorld: { x: number; y: number; z: number },
): { deltaX: number; deltaY: number; deltaZ: number } {
  return alignSupineHeadToPillowSoft(humanoidRoot, pillowWorld, 1);
}

/**
 * Head→pillow with optional Y blend. yBlend=1 is full XYZ; yBlend=0 is XZ-only.
 * Rigid whole-body tip cannot put head on pillow AND keep feet on the seat; blend trades both.
 */
export function alignSupineHeadToPillowSoft(
  humanoidRoot: Object3D,
  pillowWorld: { x: number; y: number; z: number },
  yBlend: number,
): { deltaX: number; deltaY: number; deltaZ: number } {
  const head = readHeadWorld(humanoidRoot);
  if (!head) return { deltaX: 0, deltaY: 0, deltaZ: 0 };
  const blend = Math.max(0, Math.min(1, yBlend));
  const deltaX = pillowWorld.x - head.x;
  const deltaY = (pillowWorld.y - head.y) * blend;
  const deltaZ = pillowWorld.z - head.z;
  if (Math.abs(deltaX) < 1e-4 && Math.abs(deltaY) < 1e-4 && Math.abs(deltaZ) < 1e-4) {
    return { deltaX: 0, deltaY: 0, deltaZ: 0 };
  }
  if (!applyWorldDisplacement(humanoidRoot, new Vector3(deltaX, deltaY, deltaZ))) {
    return { deltaX: 0, deltaY: 0, deltaZ: 0 };
  }
  return { deltaX, deltaY, deltaZ };
}

function readHeadWorld(humanoidRoot: Object3D): { x: number; y: number; z: number } | null {
  humanoidRoot.updateMatrixWorld?.(true);
  let found: { x: number; y: number; z: number } | null = null;
  const consider = (object: Object3D) => {
    if (found) return;
    if (object.name !== "head" && object.name !== "Head") return;
    const isBone = (object as Object3D & { isBone?: boolean }).isBone === true
      || (object as Object3D & { type?: string }).type === "Bone";
    if (!isBone && object.name !== "head") return;
    object.updateWorldMatrix?.(true, false);
    const e = object.matrixWorld?.elements;
    if (!e) return;
    found = { x: e[12] ?? 0, y: e[13] ?? 0, z: e[14] ?? 0 };
  };
  humanoidRoot.traverse(consider);
  humanoidRoot.traverse((object) => {
    const skinned = object as Object3D & {
      isSkinnedMesh?: boolean;
      skeleton?: { bones: Object3D[]; update?: () => void };
    };
    if (!skinned.isSkinnedMesh || !skinned.skeleton?.bones) return;
    skinned.skeleton.update?.();
    for (const bone of skinned.skeleton.bones) consider(bone);
  });
  return found;
}

/**
 * Per-frame plant hold: restore base XZ/Y with mild breathing; root Z owned by applySupinePose.
 */
export function holdSupinePlantFrame(
  root: Object3D,
  base: { x: number; y: number; z: number; scaleX: number; scaleY: number; scaleZ: number },
  breathing: number,
): void {
  root.position.y = root.userData["openClinXrSupineArticulatedSupport"] ? base.y : base.y + breathing * 0.006;
  root.position.x = base.x;
  root.position.z = base.z;
  root.scale.x = base.scaleX;
  root.scale.y = root.userData["openClinXrSupineArticulatedSupport"] ? base.scaleY : base.scaleY + breathing * 0.006;
  root.scale.z = base.scaleZ;
}

/**
 * Center the recumbent body on the stretcher XZ and nudge so the head end sits
 * toward the pillow (−X). Call after applySupinePose + plant Y.
 */
export function centerSupineBodyOnDeck(
  humanoidRoot: Object3D,
  deckCenter: { x: number; z: number },
): { deltaX: number; deltaZ: number } {
  humanoidRoot.updateMatrixWorld?.(true);
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  let any = false;
  humanoidRoot.traverse((object) => {
    const skinned = object as Object3D & {
      isSkinnedMesh?: boolean;
      geometry?: {
        attributes?: {
          position?: { count: number; getX: (i: number) => number; getY: (i: number) => number; getZ: (i: number) => number };
        };
      };
      matrixWorld?: { elements: number[] };
    };
    if (!skinned.isSkinnedMesh || !skinned.geometry?.attributes?.position) return;
    const pos = skinned.geometry.attributes.position;
    const e = skinned.matrixWorld?.elements;
    if (!e) return;
    any = true;
    const stride = Math.max(1, Math.floor(pos.count / 2000));
    for (let i = 0; i < pos.count; i += stride) {
      const vx = pos.getX(i);
      const vy = pos.getY(i);
      const vz = pos.getZ(i);
      const w = 1 / (e[3] * vx + e[7] * vy + e[11] * vz + e[15] || 1);
      const wx = (e[0] * vx + e[4] * vy + e[8] * vz + e[12]) * w;
      const wz = (e[2] * vx + e[6] * vy + e[10] * vz + e[14]) * w;
      if (wx < minX) minX = wx;
      if (wx > maxX) maxX = wx;
      if (wz < minZ) minZ = wz;
      if (wz > maxZ) maxZ = wz;
    }
  });
  if (!any) return { deltaX: 0, deltaZ: 0 };
  const bodyCx = (minX + maxX) / 2;
  const bodyCz = (minZ + maxZ) / 2;
  const deltaX = deckCenter.x - bodyCx;
  const deltaZ = deckCenter.z - bodyCz;
  // U7c: the delta is world-space (the bind vertices were measured in world
  // XZ), so it must be applied in world space — adding it to the root's
  // local position lands it rotated under a yawed slot (exam-table heading,
  // case-authored heading), leaving the body centred beside the deck.
  if (!applyWorldDisplacement(humanoidRoot, new Vector3(deltaX, 0, deltaZ))) {
    humanoidRoot.position.x += deltaX;
    humanoidRoot.position.z += deltaZ;
  }
  humanoidRoot.updateMatrixWorld?.(true);
  return { deltaX, deltaZ };
}

/** Private staged anchor: captured only by full plant, before animation-slot base capture. */
type SupineRestHead = {
  point: { x: number; y: number; z: number };
  incline: number;
  quaternion: { x: number; y: number; z: number; w: number };
  pillow?: { x: number; z: number };
};

function finitePoint(value: unknown): value is { x: number; y: number; z: number } {
  if (!value || typeof value !== "object") return false;
  const point = value as { x?: unknown; y?: unknown; z?: unknown };
  return [point.x, point.y, point.z].every((n) => typeof n === "number" && Number.isFinite(n));
}

function finiteQuaternion(value: unknown): value is SupineRestHead["quaternion"] {
  if (!finitePoint(value)) return false;
  const w = (value as { w?: unknown }).w;
  return typeof w === "number" && Number.isFinite(w);
}

function applyWorldDisplacement(root: Object3D, delta: Vector3): boolean {
  if (!finitePoint(delta)) return false;
  root.updateWorldMatrix(true, false);
  if (root.parent) {
    const determinant = root.parent.matrixWorld.determinant();
    if (!Number.isFinite(determinant) || Math.abs(determinant) < 1e-12) return false;
    const origin = root.getWorldPosition(new Vector3());
    const destination = origin.clone().add(delta);
    delta = root.parent.worldToLocal(destination).sub(root.parent.worldToLocal(origin));
  }
  if (!finitePoint(delta)) return false;
  root.position.add(delta);
  root.updateMatrixWorld(true);
  return true;
}

export function clearSupineRestHeadReference(root: Object3D): void {
  delete root.userData["openClinXrSupineRestHeadRoot"];
}

export function captureSupineRestHeadReference(root: Object3D): void {
  const head = readHeadWorld(root);
  const incline = root.userData["openClinXrSupineInclineDegrees"];
  const quaternion: unknown = root.userData["openClinXrSupineRootQuat"];
  const pillow = root.userData["openClinXrSupinePillowWorld"] as { x?: unknown; z?: unknown } | undefined;
  root.updateWorldMatrix(true, false);
  const determinant = root.matrixWorld.determinant();
  if (!head || !finitePoint(head) || !Number.isFinite(incline) || !finiteQuaternion(quaternion)
    || !Number.isFinite(determinant) || Math.abs(determinant) < 1e-12) return;
  const point = root.worldToLocal(new Vector3(head.x, head.y, head.z));
  if (!finitePoint(point)) return;
  const entry: SupineRestHead = {
    point: { x: point.x, y: point.y, z: point.z }, incline, quaternion: { ...quaternion },
  };
  if (pillow && typeof pillow.x === "number" && typeof pillow.z === "number") {
    entry.pillow = { x: pillow.x, z: pillow.z };
  }
  root.userData["openClinXrSupineRestHeadRoot"] = entry;
}

export function reapplySupineRestHeadToStoredPillow(root: Object3D): void {
  const cache = root.userData["openClinXrSupineRestHeadRoot"] as SupineRestHead | undefined;
  const pillow = root.userData["openClinXrSupinePillowWorld"] as { x?: unknown; z?: unknown } | undefined;
  // Articulated contact owns the accepted head/hips relationship; whole-root XZ replant would
  // move those support patches back off their finite mattress sections after every hold.
  // Exception: an explicitly retargeted pillow after plant must still move (replant-then-shift).
  const plantedPillow = cache?.pillow;
  const pillowMoved = cache && finitePoint(cache.point) && pillow
    && typeof pillow.x === "number" && Number.isFinite(pillow.x)
    && typeof pillow.z === "number" && Number.isFinite(pillow.z)
    && plantedPillow && typeof plantedPillow.x === "number" && typeof plantedPillow.z === "number"
    && (Math.abs(pillow.x - plantedPillow.x) > 1e-9 || Math.abs(pillow.z - plantedPillow.z) > 1e-9);
  if (root.userData["openClinXrSupineArticulatedSupport"] && !pillowMoved) return;
  const quaternion: unknown = root.userData["openClinXrSupineRootQuat"];
  if (!cache || !finitePoint(cache.point) || !finiteQuaternion(cache.quaternion)
    || !Number.isFinite(cache.incline) || cache.incline !== root.userData["openClinXrSupineInclineDegrees"]
    || !finiteQuaternion(quaternion) || !pillow
    || typeof pillow.x !== "number" || !Number.isFinite(pillow.x)
    || typeof pillow.z !== "number" || !Number.isFinite(pillow.z)) return;
  if (["x", "y", "z", "w"].some((key) => cache.quaternion[key as keyof typeof quaternion]
    !== quaternion[key as keyof typeof quaternion])) return;
  root.updateWorldMatrix(true, false);
  const anchor = root.localToWorld(new Vector3(cache.point.x, cache.point.y, cache.point.z));
  applyWorldDisplacement(root, new Vector3(pillow.x - anchor.x, 0, pillow.z - anchor.z));
}
