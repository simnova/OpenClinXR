/** Rig-derived body capsules for strand hair, fitted from the actor's own skinned surface. */

import { type Bone, Matrix4, type Object3D, Quaternion, type SkinnedMesh, Vector3 } from "three";

export const STRAND_HAIR_CAPSULE_STRIDE = 7;

export type StrandHairCapsuleBinding = {
  start: Bone;
  end: Bone;
  /**
   * Radius in hair-local (groom) units. Fitted from world-space skin
   * distances, divided by the hair frame's world scale measured at the
   * same fit moment, so it stays correct whichever order actor placement
   * scaling and hair attach happen in (H9: a fit that ran at native actor
   * scale before placement stored ~1 m radii that later exploded the sim).
   */
  radius: number;
  names: readonly [string, string];
  /**
   * Transverse upper-back fit only: endpoints are bone-local offsets in the
   * anchor (uppermost spine) frame, transformed by the anchor's live matrix
   * each frame instead of by the start/end bone positions. `start`/`end`
   * then both reference the anchor bone.
   */
  anchor?: Bone;
  startOffset?: Vector3;
  endOffset?: Vector3;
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

/** A spine bone under either numbering direction, Mixamo-prefixed or bare. */
function isSpineBoneName(name: string): boolean {
  const n = normalized(name);
  if (/^(?:mixamorig)?spine0*[0-9]+$/u.test(n)) return true;
  return n === "spine" || n === "chest" || n === "upperchest" || n === "mixamorigspine";
}

function neckStartBone(bones: readonly Bone[]): Bone | undefined {
  const necks = numberedBones(bones, "neck");
  return necks[0] ?? exact(bones, ["neck", "mixamorigNeck"]);
}

function clavicleForSide(bones: readonly Bone[], side: "L" | "R"): Bone | undefined {
  return exact(bones, [
    ...sideAliases("clavicle", side),
    ...sideAliases("collar", side),
    ...sideAliases("shoulder", side, [1]),
    `mixamorig${side === "L" ? "Left" : "Right"}Shoulder`,
  ]);
}

function upperArmForSide(bones: readonly Bone[], side: "L" | "R"): Bone | undefined {
  return exact(bones, [
    ...sideAliases("upperarm", side, [1]),
    ...sideAliases("upper_arm", side, [1]),
    `mixamorig${side === "L" ? "Left" : "Right"}Arm`,
  ]);
}

function lowerArmForSide(bones: readonly Bone[], side: "L" | "R"): Bone | undefined {
  return exact(bones, [
    ...sideAliases("lowerarm", side, [1]),
    ...sideAliases("forearm", side, [1]),
    ...sideAliases("lower_arm", side, [1]),
    `mixamorig${side === "L" ? "Left" : "Right"}ForeArm`,
  ]);
}

function boneAncestors(bone: Bone): Bone[] {
  const out: Bone[] = [];
  let node: Object3D | null = bone.parent;
  while (node) {
    if ((node as Bone).isBone) out.push(node as Bone);
    node = node.parent;
  }
  return out;
}

/**
 * Upper torso, resolved anatomically: walk from the neck toward the pelvis
 * and stop at the first spine bone met. That is the uppermost spine segment
 * regardless of whether the rig numbers its spines upward (spine01 at the
 * pelvis) or downward (spine01 at the neck). The weight chain is only the
 * bones on that short neck-to-anchor path, so pelvis/root weights can never
 * leak in. Returns null when no spine is reached before pelvis/root.
 */
function resolveUpperSpine(neck: Bone): { anchor: Bone; chain: ReadonlySet<string> } | null {
  const chain = new Set<string>();
  let node: Object3D | null = neck.parent;
  while (node) {
    if ((node as Bone).isBone) {
      chain.add(node.name);
      if (isSpineBoneName(node.name)) return { anchor: node as Bone, chain };
      const n = normalized(node.name);
      if (n === "root" || n === "hips" || n.endsWith("pelvis")) return null;
    }
    node = node.parent;
  }
  return null;
}

/** Resolve MPFB and conventional humanoid aliases without requiring one actor's exact names. */
export function resolveStrandHairCapsuleSegments(bones: readonly Bone[]): SegmentNames[] {
  const out: SegmentNames[] = [];
  const head = exact(bones, ["head", "head.x", "mixamorigHead"]);
  const neckStart = neckStartBone(bones);
  // No numbered-spine chest segment: spine numbering direction varies by rig
  // (ascending assumptions placed that capsule at the pelvis on descending
  // rigs). The torso is covered instead by the transverse upper-back fit in
  // fitStrandHairBodyCapsules, which resolves the upper spine by ancestry.
  if (neckStart && head) {
    out.push({ start: neckStart.name, end: head.name, chain: chainBetween(neckStart, head) });
  }
  for (const side of ["L", "R"] as const) {
    const clavicle = clavicleForSide(bones, side);
    const upper = upperArmForSide(bones, side);
    const lower = lowerArmForSide(bones, side);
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

function robustPercentile(values: readonly number[], q: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * q) - 1))] as number;
}

/**
 * Fit the one transverse upper-back capsule from the upper-torso skin cloud.
 *
 * Anatomical frame at fit time: up is the spine-anchor-to-neck direction,
 * transverse is the clavicle-to-clavicle direction orthogonalised against up,
 * and posterior is their cross product (right x up), flipped only when the
 * clavicle midpoint clearly sits on the cross-product side. The capsule axis
 * runs transversely through the spine anchor at the median height of the
 * posterior-half subset (points behind the spine axis): the whole-cloud
 * median sits up at chest/neck level, above the back surface this capsule
 * exists to support. Its ends are the cloud's 5th/95th transverse
 * percentiles (shoulder span). The spine origin is at the back of the torso
 * cross-section, not its centre, so the axis is offset from it by half the
 * anterior/posterior extent difference and the radius is half their sum
 * (the cross-section centre fit, extents at the 99th/1st posterior
 * percentiles): the posterior surface then sits exactly at the measured
 * posterior extent, without the roughly 2x overinflation a full radial
 * percentile would produce. Endpoints are
 * stored as offsets in the anchor bone's local frame so the provider can
 * follow the live upper spine. Any unsupported rig shape (missing
 * neck/clavicles/anchor lineage, degenerate frame, thin cloud) omits the
 * fit instead of guessing.
 */
function fitTransverseUpperBack(
  primary: SkinnedMesh,
  meshes: readonly SkinnedMesh[],
): StrandHairCapsuleBinding | null {
  const bones = primary.skeleton.bones;
  const neck = neckStartBone(bones);
  const clavL = clavicleForSide(bones, "L");
  const clavR = clavicleForSide(bones, "R");
  if (!neck || !clavL || !clavR) return null;
  const resolved = resolveUpperSpine(neck);
  if (!resolved) return null;
  const { anchor, chain } = resolved;
  // The shoulder girdle must hang from this anchor; a clavicle branching
  // from elsewhere means the transverse frame would not describe the torso.
  if (!boneAncestors(clavL).includes(anchor) || !boneAncestors(clavR).includes(anchor)) return null;

  const anchorPos = new Vector3();
  const neckPos = new Vector3();
  const clavLPos = new Vector3();
  const clavRPos = new Vector3();
  anchor.getWorldPosition(anchorPos);
  neck.getWorldPosition(neckPos);
  clavL.getWorldPosition(clavLPos);
  clavR.getWorldPosition(clavRPos);

  const up = neckPos.clone().sub(anchorPos);
  if (up.lengthSq() < 1e-12) return null;
  up.normalize();
  const transverseRaw = clavRPos.clone().sub(clavLPos);
  const transverse = transverseRaw.clone().sub(up.clone().multiplyScalar(transverseRaw.dot(up)));
  // Transverse must be a real direction, not near-parallel to the spine.
  if (transverse.lengthSq() < 0.04 * transverseRaw.lengthSq() || transverse.lengthSq() < 1e-12) return null;
  transverse.normalize();
  const posterior = new Vector3().crossVectors(transverse, up);
  const clavMid = clavLPos.clone().add(clavRPos).multiplyScalar(0.5);
  // posterior = right x up already points backward for correctly labelled
  // sides; flip only on clear evidence from the clavicle midpoint position.
  if (clavMid.clone().sub(anchorPos).dot(posterior) > 0) posterior.multiplyScalar(-1);

  const transverseValues: number[] = [];
  const upValues: number[] = [];
  const posteriorValues: number[] = [];
  const vertex = new Vector3();
  const rel = new Vector3();
  for (const mesh of meshes) {
    const joints = mesh.geometry.getAttribute("skinIndex");
    const weights = mesh.geometry.getAttribute("skinWeight");
    const position = mesh.geometry.getAttribute("position");
    if (!joints || !weights || !position) continue;
    const chainIndices = new Set<number>();
    for (let i = 0; i < mesh.skeleton.bones.length; i++) {
      if (chain.has((mesh.skeleton.bones[i] as Bone).name)) chainIndices.add(i);
    }
    if (chainIndices.size === 0) continue;
    for (let i = 0; i < position.count; i++) {
      let influence = 0;
      for (let k = 0; k < 4; k++) {
        if (chainIndices.has(joints.getComponent(i, k))) influence += weights.getComponent(i, k);
      }
      if (influence < 0.5) continue;
      mesh.getVertexPosition(i, vertex).applyMatrix4(mesh.matrixWorld);
      rel.copy(vertex).sub(anchorPos);
      transverseValues.push(rel.dot(transverse));
      upValues.push(rel.dot(up));
      posteriorValues.push(rel.dot(posterior));
    }
  }
  if (transverseValues.length < 16) return null;
  const tLo = robustPercentile(transverseValues, 0.05);
  const tHi = robustPercentile(transverseValues, 0.95);
  const posteriorExtent = robustPercentile(posteriorValues, 0.99);
  const anteriorExtent = -robustPercentile(posteriorValues, 0.01);
  if (!(tHi > tLo) || !(posteriorExtent > 0) || !(anteriorExtent > 0)
    || !Number.isFinite(posteriorExtent) || !Number.isFinite(anteriorExtent)) return null;
  const radius = (posteriorExtent + anteriorExtent) / 2;
  const axisPosterior = (posteriorExtent - anteriorExtent) / 2;
  // Centre height from the posterior-half subset (see doc comment);
  // fall back to the whole-cloud median when that subset is too thin.
  const backUpValues = upValues.filter((_, i) => (posteriorValues[i] as number) > 0);
  const uCenter = backUpValues.length >= 16
    ? robustPercentile(backUpValues, 0.5)
    : robustPercentile(upValues, 0.5);

  const axisPoint = (t: number): Vector3 =>
    anchorPos.clone()
      .add(transverse.clone().multiplyScalar(t))
      .add(up.clone().multiplyScalar(uCenter))
      .add(posterior.clone().multiplyScalar(axisPosterior));
  const anchorInverse = new Matrix4().copy(anchor.matrixWorld).invert();
  const startOffset = axisPoint(tLo).applyMatrix4(anchorInverse);
  const endOffset = axisPoint(tHi).applyMatrix4(anchorInverse);
  return {
    start: anchor,
    end: anchor,
    radius,
    names: [`${anchor.name}:upperBackL`, `${anchor.name}:upperBackR`],
    anchor,
    startOffset,
    endOffset,
  };
}

/**
 * Fit collision radii from the actor's live skinned surface. A segment with no
 * meaningful skin sample is omitted; there is deliberately no guessed radius.
 */
export function fitStrandHairBodyCapsules(
  meshes: readonly SkinnedMesh[],
  groomToBone?: Matrix4,
): StrandHairCapsuleBinding[] {
  const primary = meshes.find((mesh) => mesh.skeleton.bones.length > 0);
  if (!primary) return [];
  for (const mesh of meshes) {
    mesh.updateWorldMatrix(true, false);
    // Attached-mode SkinnedMesh refreshes bindMatrixInverse only inside its
    // recursive updateMatrixWorld(), which a render may not have run since
    // placement changed the actor root. getVertexPosition() uses that stale
    // inverse, scaling every fitted distance by the placement ratio (H9 fan:
    // ~1 m radii). Force the recursive update so bindMatrixInverse, bone
    // matrices and mesh world all describe the same fit moment.
    mesh.updateMatrixWorld(true);
    // Skeleton.update() reads bone.matrixWorld as-is (three does not refresh
    // it there), and bones may sit outside the mesh subtree, so force every
    // bone current too before measuring.
    for (const bone of mesh.skeleton.bones) bone.updateWorldMatrix(true, false);
    mesh.skeleton.update();
  }
  // Hair-local units for fitted radii: the hair frame's world scale at this
  // same fit moment (head bone world * groom-to-bone, or the head bone alone
  // when no groom transform is supplied). Dividing fit-time world radii by
  // it makes the stored radius independent of any actor root scaling that
  // placement applies before or after attach (H9).
  let hairScaleAtFit = 1;
  const headBone = exact(primary.skeleton.bones, ["head", "head.x", "mixamorigHead"]);
  if (headBone) {
    headBone.updateWorldMatrix(true, false);
    const hairFit = groomToBone
      ? headBone.matrixWorld.clone().multiply(groomToBone)
      : headBone.matrixWorld;
    const fitScale = new Vector3();
    hairFit.decompose(new Vector3(), new Quaternion(), fitScale);
    const avg = (Math.abs(fitScale.x) + Math.abs(fitScale.y) + Math.abs(fitScale.z)) / 3;
    if (avg > 0 && Number.isFinite(avg)) hairScaleAtFit = avg;
  }
  const segments = resolveStrandHairCapsuleSegments(primary.skeleton.bones);
  const worldA = new Vector3();
  const worldB = new Vector3();
  const vertex = new Vector3();
  const fitted: StrandHairCapsuleBinding[] = [];
  // Torso coverage is the transverse upper-back capsule (slot 0, as the old
  // chest segment held it); neck and arm segments follow. The strand shader
  // and sim both read at most six capsules, so the total is capped here.
  const transverse = fitTransverseUpperBack(primary, meshes);
  if (transverse) fitted.push(transverse);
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
  for (const binding of fitted) binding.radius /= hairScaleAtFit;
  return fitted.slice(0, 6);
}

/** Bind fitted capsules (hair-local radii) to a hair object and serialize them head-local each frame. */
export function createStrandHairCapsuleProvider(
  bindings: readonly StrandHairCapsuleBinding[], hairObject: Object3D, clearance = 0,
): StrandHairCapsuleProvider {
  const packed = new Float32Array(bindings.length * STRAND_HAIR_CAPSULE_STRIDE);
  const inverse = new Matrix4();
  const start = new Vector3();
  const end = new Vector3();
  return () => {
    hairObject.updateWorldMatrix(true, false);
    inverse.copy(hairObject.matrixWorld).invert();
    // Binding radii are hair-local units (converted at fit time), and
    // hair-local coordinates are invariant to actor root scaling, so no
    // per-frame scale division: dividing by the current world scale was
    // the H9 fan (fit at native scale, placed at ~1x, radius stayed ~1 m).
    for (let i = 0; i < bindings.length; i++) {
      const binding = bindings[i] as StrandHairCapsuleBinding;
      if (binding.anchor && binding.startOffset && binding.endOffset) {
        // Transverse upper-back capsule: fitted endpoints ride on the live
        // upper-spine matrix. Reused temp vectors only — no per-frame scans
        // or allocations.
        binding.anchor.updateWorldMatrix(true, false);
        start.copy(binding.startOffset).applyMatrix4(binding.anchor.matrixWorld).applyMatrix4(inverse);
        end.copy(binding.endOffset).applyMatrix4(binding.anchor.matrixWorld).applyMatrix4(inverse);
      } else {
        binding.start.getWorldPosition(start).applyMatrix4(inverse);
        binding.end.getWorldPosition(end).applyMatrix4(inverse);
      }
      const offset = i * STRAND_HAIR_CAPSULE_STRIDE;
      packed[offset] = start.x;
      packed[offset + 1] = start.y;
      packed[offset + 2] = start.z;
      packed[offset + 3] = end.x;
      packed[offset + 4] = end.y;
      packed[offset + 5] = end.z;
      packed[offset + 6] = binding.radius + clearance;
    }
    return packed;
  };
}
