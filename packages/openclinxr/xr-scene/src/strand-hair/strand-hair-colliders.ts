/** Rig-derived body capsules for strand hair, fitted from the actor's own skinned surface. */

import { type Bone, Matrix4, type Object3D, Quaternion, type SkinnedMesh, Vector3 } from "three";

export const STRAND_HAIR_CAPSULE_STRIDE = 7;

export type StrandHairCapsuleBinding = {
  start: Bone;
  end: Bone;
  /** Radius in actor world units at fit time. */
  radius: number;
  names: readonly [string, string];
};

/** Returns packed head/groom-local capsules: ax, ay, az, bx, by, bz, radius. */
export type StrandHairCapsuleProvider = () => Float32Array;

type SegmentNames = { start: string; end: string; chain: ReadonlySet<string> };

const normalized = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]/gu, "");

function numbered(name: string, stem: string): number | null {
  const match = normalized(name).match(new RegExp(`^${stem}0*([0-9]+)$`, "u"));
  return match?.[1] ? Number(match[1]) : null;
}

function exact(bones: readonly Bone[], aliases: readonly string[]): Bone | undefined {
  const wanted = new Set(aliases.map(normalized));
  return bones.find((bone) => wanted.has(normalized(bone.name)));
}

function numberedBones(bones: readonly Bone[], stem: string): Bone[] {
  return bones
    .map((bone) => ({ bone, number: numbered(bone.name, stem) }))
    .filter((item): item is { bone: Bone; number: number } => item.number !== null)
    .sort((a, b) => a.number - b.number)
    .map((item) => item.bone);
}

function sideAliases(stem: string, side: "L" | "R", indices: readonly number[] = []): string[] {
  const suffix = side.toLowerCase();
  const stems = indices.length === 0 ? [stem] : indices.flatMap((index) => [
    `${stem}${index}`,
    `${stem}${String(index).padStart(2, "0")}`,
  ]);
  return stems.flatMap((value) => [`${value}.${side}`, `${value}_${side}`, `${value}${suffix}`]);
}

function chainBetween(start: Bone, end: Bone): ReadonlySet<string> {
  // The end joint belongs to the next anatomical region (head after neck,
  // lower arm after upper arm), so exclude its weights from this radius fit.
  const names = new Set<string>([start.name]);
  let node: Object3D | null = end.parent;
  while (node && node !== start) {
    if ((node as Bone).isBone) names.add(node.name);
    node = node.parent;
  }
  return names;
}

/** Resolve MPFB and conventional humanoid aliases without requiring one actor's exact names. */
export function resolveStrandHairCapsuleSegments(bones: readonly Bone[]): SegmentNames[] {
  const out: SegmentNames[] = [];
  const spines = numberedBones(bones, "spine");
  const necks = numberedBones(bones, "neck");
  const head = exact(bones, ["head", "head.x", "mixamorigHead"]);
  const neckStart = necks[0] ?? exact(bones, ["neck", "mixamorigNeck"]);
  // Start in the upper half of a numbered spine chain: this covers chest/back,
  // while the radius is still derived exclusively from vertices weighted there.
  const chestStart = spines.length > 0
    ? spines[Math.min(Math.floor(spines.length / 2), spines.length - 1)]
    : exact(bones, ["chest", "upperChest", "mixamorigSpine1", "mixamorigSpine2"]);
  const chestEnd = spines.length > 1 ? spines[spines.length - 1] : undefined;
  if (chestStart && chestEnd && chestStart !== chestEnd) {
    out.push({ start: chestStart.name, end: chestEnd.name, chain: chainBetween(chestStart, chestEnd) });
  }
  if (neckStart && head) {
    out.push({ start: neckStart.name, end: head.name, chain: chainBetween(neckStart, head) });
  }
  for (const side of ["L", "R"] as const) {
    const clavicle = exact(bones, [
      ...sideAliases("clavicle", side),
      ...sideAliases("collar", side),
      ...sideAliases("shoulder", side, [1]),
      `mixamorig${side === "L" ? "Left" : "Right"}Shoulder`,
    ]);
    const upper = exact(bones, [
      ...sideAliases("upperarm", side, [1]),
      ...sideAliases("upper_arm", side, [1]),
      `mixamorig${side === "L" ? "Left" : "Right"}Arm`,
    ]);
    const lower = exact(bones, [
      ...sideAliases("lowerarm", side, [1]),
      ...sideAliases("forearm", side, [1]),
      ...sideAliases("lower_arm", side, [1]),
      `mixamorig${side === "L" ? "Left" : "Right"}ForeArm`,
    ]);
    if (clavicle && upper) {
      out.push({ start: clavicle.name, end: upper.name, chain: chainBetween(clavicle, upper) });
    }
    if (upper && lower) {
      out.push({ start: upper.name, end: lower.name, chain: chainBetween(upper, lower) });
    }
  }
  return out;
}

function pointAxisDistance(point: Vector3, start: Vector3, end: Vector3): number {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const dz = end.z - start.z;
  const len2 = dx * dx + dy * dy + dz * dz;
  // Fit cross-section radius to the bone axis, not distance to its finite
  // endpoints. Axial skin beyond a joint otherwise inflates an upper-arm
  // radius to roughly the whole bone length; the runtime capsule still has
  // finite endpoints and neighbouring joint capsules provide end coverage.
  const t = len2 > 1e-12
    ? ((point.x - start.x) * dx + (point.y - start.y) * dy + (point.z - start.z) * dz) / len2
    : 0;
  return Math.hypot(point.x - start.x - dx * t, point.y - start.y - dy * t, point.z - start.z - dz * t);
}

/**
 * Fit collision radii from the actor's live skinned surface. A segment with no
 * meaningful skin sample is omitted; there is deliberately no guessed radius.
 */
export function fitStrandHairBodyCapsules(meshes: readonly SkinnedMesh[]): StrandHairCapsuleBinding[] {
  const primary = meshes.find((mesh) => mesh.skeleton.bones.length > 0);
  if (!primary) return [];
  for (const mesh of meshes) {
    mesh.updateWorldMatrix(true, false);
    mesh.skeleton.update();
  }
  const segments = resolveStrandHairCapsuleSegments(primary.skeleton.bones);
  const worldA = new Vector3();
  const worldB = new Vector3();
  const vertex = new Vector3();
  const fitted: StrandHairCapsuleBinding[] = [];
  for (const segment of segments) {
    const start = primary.skeleton.bones.find((bone) => bone.name === segment.start);
    const end = primary.skeleton.bones.find((bone) => bone.name === segment.end);
    if (!start || !end) continue;
    start.getWorldPosition(worldA);
    end.getWorldPosition(worldB);
    const distances: number[] = [];
    for (const mesh of meshes) {
      const joints = mesh.geometry.getAttribute("skinIndex");
      const weights = mesh.geometry.getAttribute("skinWeight");
      const position = mesh.geometry.getAttribute("position");
      if (!joints || !weights || !position) continue;
      const chainIndices = new Set<number>();
      for (let i = 0; i < mesh.skeleton.bones.length; i++) {
        if (segment.chain.has((mesh.skeleton.bones[i] as Bone).name)) chainIndices.add(i);
      }
      if (chainIndices.size === 0) continue;
      for (let i = 0; i < position.count; i++) {
        let influence = 0;
        for (let k = 0; k < 4; k++) {
          if (chainIndices.has(joints.getComponent(i, k))) influence += weights.getComponent(i, k);
        }
        if (influence < 0.5) continue;
        mesh.getVertexPosition(i, vertex).applyMatrix4(mesh.matrixWorld);
        distances.push(pointAxisDistance(vertex, worldA, worldB));
      }
    }
    if (distances.length < 4) continue;
    distances.sort((a, b) => a - b);
    // A robust surface radius ignores isolated loose vertices but encloses the
    // actor's weighted body surface. The value itself always comes from skin.
    const radius = distances[Math.min(distances.length - 1, Math.ceil(distances.length * 0.95) - 1)] as number;
    if (!(radius > 0) || !Number.isFinite(radius)) continue;
    fitted.push({ start, end, radius, names: [segment.start, segment.end] });
  }
  return fitted;
}

/** Bind fitted world-space capsules to a hair object and serialize them head-local each frame. */
export function createStrandHairCapsuleProvider(
  bindings: readonly StrandHairCapsuleBinding[], hairObject: Object3D, clearance = 0,
): StrandHairCapsuleProvider {
  const packed = new Float32Array(bindings.length * STRAND_HAIR_CAPSULE_STRIDE);
  const inverse = new Matrix4();
  const start = new Vector3();
  const end = new Vector3();
  const scale = new Vector3();
  const rotation = new Quaternion();
  const translation = new Vector3();
  return () => {
    hairObject.updateWorldMatrix(true, false);
    inverse.copy(hairObject.matrixWorld).invert();
    hairObject.matrixWorld.decompose(translation, rotation, scale);
    const worldPerLocal = (Math.abs(scale.x) + Math.abs(scale.y) + Math.abs(scale.z)) / 3 || 1;
    for (let i = 0; i < bindings.length; i++) {
      const binding = bindings[i] as StrandHairCapsuleBinding;
      binding.start.getWorldPosition(start).applyMatrix4(inverse);
      binding.end.getWorldPosition(end).applyMatrix4(inverse);
      const offset = i * STRAND_HAIR_CAPSULE_STRIDE;
      packed[offset] = start.x;
      packed[offset + 1] = start.y;
      packed[offset + 2] = start.z;
      packed[offset + 3] = end.x;
      packed[offset + 4] = end.y;
      packed[offset + 5] = end.z;
      packed[offset + 6] = binding.radius / worldPerLocal + clearance;
    }
    return packed;
  };
}
