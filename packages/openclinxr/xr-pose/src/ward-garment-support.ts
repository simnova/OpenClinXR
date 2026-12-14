/** Garment-to-support correction via correct affine skin mapping.
 * world = matrixWorld * bindMatrixInverse * SUM(w_i * bone.matrixWorld * boneInverses[i]) * bindMatrix.
 * Magnitude-preserving: corrected WORLD POINT mapped through inverse(total) to local POSITION.
 * Clones geometry per mesh; baseline rest in WeakMap; recompute-from-rest each frame.
 */
import { Matrix4, type Object3D, type SkinnedMesh, Vector3 } from "three";

export type GarmentSupportPlane = {
  origin: Vector3;
  normal: Vector3;
  contains?: (world: Vector3) => boolean;
};

export type GarmentSupportResult = {
  mesh: string;
  correctedVertices: number;
  skippedOutsideFootprint: number;
  maxLiftMeters: number;
  status: "corrected" | "clear" | "infeasible";
  refusal?: string;
};

const BASELINE = new WeakMap<object, Float32Array>();
const CLONED = new WeakSet<object>();
const AT_REST = new WeakMap<object, boolean>();

export const GARMENT_PREFIX = "openclinxr_real_garment_";
export const GARMENT_TAG = "openclinxr:garment";
export const MAX_LIFT_METERS = 0.25;
export const MIN_GAP_METERS = 0.002;

// Module scratch: avoids per-vertex allocation on the hot path.
let combinedScratch = new Float64Array(0);
const flatA = new Float64Array(16);
const probeWorld = new Vector3();
const scratchTarget = new Vector3();

function mulInto(out: Float64Array, o: number, a: ArrayLike<number>, b: ArrayLike<number>): void {
  const a11 = a[0] ?? 0; const a12 = a[4] ?? 0; const a13 = a[8] ?? 0; const a14 = a[12] ?? 0;
  const a21 = a[1] ?? 0; const a22 = a[5] ?? 0; const a23 = a[9] ?? 0; const a24 = a[13] ?? 0;
  const a31 = a[2] ?? 0; const a32 = a[6] ?? 0; const a33 = a[10] ?? 0; const a34 = a[14] ?? 0;
  const a41 = a[3] ?? 0; const a42 = a[7] ?? 0; const a43 = a[11] ?? 0; const a44 = a[15] ?? 0;
  const b11 = b[0] ?? 0; const b12 = b[4] ?? 0; const b13 = b[8] ?? 0; const b14 = b[12] ?? 0;
  const b21 = b[1] ?? 0; const b22 = b[5] ?? 0; const b23 = b[9] ?? 0; const b24 = b[13] ?? 0;
  const b31 = b[2] ?? 0; const b32 = b[6] ?? 0; const b33 = b[10] ?? 0; const b34 = b[14] ?? 0;
  const b41 = b[3] ?? 0; const b42 = b[7] ?? 0; const b43 = b[11] ?? 0; const b44 = b[15] ?? 0;
  out[o] = a11 * b11 + a12 * b21 + a13 * b31 + a14 * b41;
  out[o + 1] = a21 * b11 + a22 * b21 + a23 * b31 + a24 * b41;
  out[o + 2] = a31 * b11 + a32 * b21 + a33 * b31 + a34 * b41;
  out[o + 3] = a41 * b11 + a42 * b21 + a43 * b31 + a44 * b41;
  out[o + 4] = a11 * b12 + a12 * b22 + a13 * b32 + a14 * b42;
  out[o + 5] = a21 * b12 + a22 * b22 + a23 * b32 + a24 * b42;
  out[o + 6] = a31 * b12 + a32 * b22 + a33 * b32 + a34 * b42;
  out[o + 7] = a41 * b12 + a42 * b22 + a43 * b32 + a44 * b42;
  out[o + 8] = a11 * b13 + a12 * b23 + a13 * b33 + a14 * b43;
  out[o + 9] = a21 * b13 + a22 * b23 + a23 * b33 + a24 * b43;
  out[o + 10] = a31 * b13 + a32 * b23 + a33 * b33 + a34 * b43;
  out[o + 11] = a41 * b13 + a42 * b23 + a43 * b33 + a44 * b43;
  out[o + 12] = a11 * b14 + a12 * b24 + a13 * b34 + a14 * b44;
  out[o + 13] = a21 * b14 + a22 * b24 + a23 * b34 + a24 * b44;
  out[o + 14] = a31 * b14 + a32 * b24 + a33 * b34 + a34 * b44;
  out[o + 15] = a41 * b14 + a42 * b24 + a43 * b34 + a44 * b44;
}

function ensureCloned(mesh: SkinnedMesh): void {
  if (CLONED.has(mesh)) return;
  mesh.geometry = mesh.geometry.clone();
  CLONED.add(mesh);
}

function baseline(mesh: SkinnedMesh): Float32Array | null {
  const pos = mesh.geometry.getAttribute("position") as unknown as { count: number; getX(i: number): number; getY(i: number): number; getZ(i: number): number } | undefined;
  if (!pos) return null;
  const hit = BASELINE.get(mesh);
  if (hit && hit.length === pos.count * 3) return hit;
  const rest = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i += 1) {
    rest[i * 3] = pos.getX(i); rest[i * 3 + 1] = pos.getY(i); rest[i * 3 + 2] = pos.getZ(i);
  }
  BASELINE.set(mesh, rest);
  // Rest captured from current bytes, so the clone holds rest.
  AT_REST.set(mesh, true);
  return rest;
}

function writeRest(mesh: SkinnedMesh, rest: Float32Array): void {
  const pos = mesh.geometry.getAttribute("position");
  if (!pos) return;
  // setXYZ handles interleaved and packed layouts alike.
  for (let i = 0; i < pos.count; i += 1) pos.setXYZ(i, rest[i * 3] ?? 0, rest[i * 3 + 1] ?? 0, rest[i * 3 + 2] ?? 0);
  pos.needsUpdate = true;
  mesh.geometry.computeVertexNormals();
  mesh.geometry.computeBoundingSphere();
  mesh.geometry.computeBoundingBox();
  AT_REST.set(mesh, true);
}

function ensureRest(mesh: SkinnedMesh, rest: Float32Array): void {
  if (AT_REST.get(mesh) === true) return;
  // Unknown or dirty: restore so infeasible leaves rest bytes.
  writeRest(mesh, rest);
}

function correctionFinite(v: Vector3): boolean {
  return Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z) && v.length() < 10;
}

/** Independent oracle: actual Three skinned world position. */
export function skinnedWorldOracle(mesh: SkinnedMesh, index: number, out: Vector3): Vector3 {
  const m = mesh as SkinnedMesh & { getVertexPosition?: (i: number, t: Vector3) => Vector3 };
  if (typeof m.getVertexPosition !== "function") throw new Error("getVertexPosition unavailable");
  const local = new Vector3();
  m.getVertexPosition(index, local);
  return out.copy(local).applyMatrix4(mesh.matrixWorld);
}

/** Refuse any active position morph influence: the true field is mesh.morphTargetInfluences. */
function activeMorphRefusal(mesh: SkinnedMesh): string | null {
  const geo = mesh.geometry as unknown as {
    morphAttributes?: { position?: unknown[] };
    morphTargetsRelative?: boolean;
  };
  const positions = geo.morphAttributes?.position;
  if (Array.isArray(positions) && positions.length > 0) {
    const live = (mesh as unknown as { morphTargetInfluences?: unknown }).morphTargetInfluences;
    if (Array.isArray(live) && live.some((v) => typeof v === "number" && (Math.abs(v) > 1e-9 || !Number.isFinite(v)))) {
      return "active position morph influence unsupported; rest restored";
    }
  }
  const mat = (mesh as unknown as { material?: { morphTargets?: boolean; morphNormals?: boolean } }).material;
  void mat;
  return null;
}

/** Correct total skin matrix: M * bindMatrixInverse * S * bindMatrix, S = SUM(w * boneWorld * boneInverse).
 * R2: Three applies RAW skin weights (no normalization). Require finite nonnegative weights,
 * integer indices in [0, boneCount), and sum ≈ 1 (tolerance 1e-3: exporter quantization slack).
 * Any violation refuses; rest is restored by the caller. */
const SKIN_WEIGHT_SUM_TOLERANCE = 1e-3;
function totalMatrix(mesh: SkinnedMesh, index: number): Matrix4 | null {
  const skinIndex = mesh.geometry.getAttribute("skinIndex") as unknown as { getX(i: number): number; getY(i: number): number; getZ(i: number): number; getW(i: number): number } | undefined;
  const skinWeight = mesh.geometry.getAttribute("skinWeight") as unknown as { getX(i: number): number; getY(i: number): number; getZ(i: number): number; getW(i: number): number } | undefined;
  const skel = mesh.skeleton;
  if (!skinIndex || !skinWeight || !skel || !skel.boneInverses) return null;
  const boneCount = skel.bones.length;
  let wSum = 0;
  const w: number[] = [0, 0, 0, 0];
  const b: number[] = [0, 0, 0, 0];
  for (let lane = 0; lane < 4; lane += 1) {
    const wt = lane === 0 ? skinWeight.getX(index) : lane === 1 ? skinWeight.getY(index) : lane === 2 ? skinWeight.getZ(index) : skinWeight.getW(index);
    const raw = lane === 0 ? skinIndex.getX(index) : lane === 1 ? skinIndex.getY(index) : lane === 2 ? skinIndex.getZ(index) : skinIndex.getW(index);
    if (!Number.isFinite(wt) || wt < 0 || !Number.isFinite(raw) || !Number.isInteger(raw) || raw < 0 || raw >= boneCount) return null;
    w[lane] = wt; b[lane] = raw; wSum += wt;
  }
  if (!Number.isFinite(wSum) || Math.abs(wSum - 1) > SKIN_WEIGHT_SUM_TOLERANCE) return null;
  const acc = new Matrix4();
  let first = true;
  const term = new Matrix4();
  for (let lane = 0; lane < 4; lane += 1) {
    const weight = w[lane]!;
    if (weight === 0) continue;
    const bone = skel.bones[b[lane]!];
    const inv = skel.boneInverses[b[lane]!];
    if (!bone || !inv) return null;
    term.copy(inv).premultiply(bone.matrixWorld);
    term.multiplyScalar(weight);
    if (first) { acc.copy(term); first = false; }
    else for (let e = 0; e < 16; e += 1) acc.elements[e]! += term.elements[e]!;
  }
  if (first) return null;
  // total = M * bindMatrixInverse * acc * bindMatrix
  return new Matrix4().copy(mesh.bindMatrix).premultiply(acc).premultiply(mesh.bindMatrixInverse).premultiply(mesh.matrixWorld);
}

export function isGarmentMesh(o: Object3D): o is SkinnedMesh {
  if ((o as SkinnedMesh).isSkinnedMesh !== true) return false;
  if (typeof o.name === "string" && o.name.startsWith(GARMENT_PREFIX)) return true;
  const tag = (o as { userData?: Record<string, unknown> }).userData?.[GARMENT_TAG];
  return tag === true;
}

/** Shared per-actor garment registration: bed reference + finite planes. Rebuilt per frame. */
type GarmentRegistration = { bed: Object3D; planes: GarmentSupportPlane[]; buildPlanes?: (bed: Object3D) => GarmentSupportPlane[] };
const REGISTRY = new WeakMap<Object3D, GarmentRegistration>();

export function registerGarmentSupport(root: Object3D, bed: Object3D, planes: GarmentSupportPlane[], buildPlanes?: (bed: Object3D) => GarmentSupportPlane[]): void {
  REGISTRY.set(root, { bed, planes: planes.map((p) => ({ ...p, origin: p.origin.clone(), normal: p.normal.clone() })), ...(buildPlanes ? { buildPlanes } : {}) });
}

export function registeredGarmentSupport(root: Object3D): GarmentRegistration | undefined {
  return REGISTRY.get(root);
}

/** One-argument per-frame reapply: rebuilds current finite planes via stored factory. No-op unless registered. */
export function reapplyStoredGarmentSupport(root: Object3D): void {
  const reg = REGISTRY.get(root);
  if (!reg || !reg.buildPlanes) return;
  reapplyGarmentSupport(root, reg.buildPlanes);
}

/** Per-frame reapply: rebuild finite planes from CURRENT bed reference, then correct. */
export function reapplyGarmentSupport(root: Object3D, buildPlanes: (bed: Object3D) => GarmentSupportPlane[]): void {
  const reg = REGISTRY.get(root);
  if (!reg) return;
  const planes = buildPlanes(reg.bed);
  reg.planes = planes;
  root.updateMatrixWorld(true);
  root.traverse((object) => {
    if (isGarmentMesh(object)) correctGarmentAgainstSupport(object, planes);
  });
}

export function correctGarmentAgainstSupport(
  garment: SkinnedMesh,
  planes: GarmentSupportPlane[],
  options?: { minGapMeters?: number; maxLiftMeters?: number },
): GarmentSupportResult {
  const minGap = options?.minGapMeters ?? MIN_GAP_METERS;
  const maxLift = options?.maxLiftMeters ?? MAX_LIFT_METERS;
  const base: GarmentSupportResult = { mesh: garment.name, correctedVertices: 0, skippedOutsideFootprint: 0, maxLiftMeters: 0, status: "clear" };
  const position = garment.geometry.getAttribute("position");
  if (!position) return base;
  ensureCloned(garment);
  const rest = baseline(garment);
  if (!rest) return base;
  garment.updateMatrixWorld(true);
  garment.skeleton?.update?.();
  const morphRefusal = activeMorphRefusal(garment);
  if (morphRefusal) { ensureRest(garment, rest); return { ...base, status: "infeasible", refusal: morphRefusal }; }
  const mdet = new Matrix4().copy(garment.matrixWorld).determinant();
  if (!Number.isFinite(mdet) || Math.abs(mdet) < 1e-12) {
    ensureRest(garment, rest);
    return { ...base, status: "infeasible", refusal: "singular garment matrixWorld; rest restored" };
  }
  const oracle = (garment as SkinnedMesh & { getVertexPosition?: unknown }).getVertexPosition;
  if (typeof oracle !== "function") {
    ensureRest(garment, rest);
    return { ...base, status: "infeasible", refusal: "getVertexPosition unavailable; rest restored" };
  }

  const count = position.count;
  const skel = garment.skeleton;
  // getX-style accessors handle interleaved and packed layouts; never index .array directly.
  const skinIndexAttr = garment.geometry.getAttribute("skinIndex") as unknown as { getX(i: number): number; getY(i: number): number; getZ(i: number): number; getW(i: number): number } | undefined;
  const skinWeightAttr = garment.geometry.getAttribute("skinWeight") as unknown as { getX(i: number): number; getY(i: number): number; getZ(i: number): number; getW(i: number): number } | undefined;
  const hasFlat = Boolean(skel && skinIndexAttr && skinWeightAttr && skel.boneInverses && skel.bones);

  // Snapshot plane normal/origin once; contains reuses one Vector3 (callers clone it).
  const planeCount = planes.length;
  const pOx = new Float64Array(Math.max(0, planeCount));
  const pOy = new Float64Array(Math.max(0, planeCount));
  const pOz = new Float64Array(Math.max(0, planeCount));
  const pNx = new Float64Array(Math.max(0, planeCount));
  const pNy = new Float64Array(Math.max(0, planeCount));
  const pNz = new Float64Array(Math.max(0, planeCount));
  const pContains: Array<((world: Vector3) => boolean) | undefined> = new Array(planeCount);
  for (let p = 0; p < planeCount; p += 1) {
    const plane = planes[p]!;
    pOx[p] = plane.origin.x; pOy[p] = plane.origin.y; pOz[p] = plane.origin.z;
    pNx[p] = plane.normal.x; pNy[p] = plane.normal.y; pNz[p] = plane.normal.z;
    pContains[p] = plane.contains;
  }

  // Per-bone skin offset B = boneWorld * boneInverse, plus D = M * bindMatrixInverse.
  // World per vertex mirrors three's applyBoneTransform exactly (raw weights, w=1
  // point after the weighted sum): base = bind * rest, acc = SUM(w * B * base),
  // world = D * acc. A nonzero lane with a missing bone throws in three, so it
  // refuses here as getVertexPosition-unavailable, exactly like the old scan.
  const boneCount = skel?.bones.length ?? 0;
  if (hasFlat && combinedScratch.length < boneCount * 16) combinedScratch = new Float64Array(boneCount * 16);
  if (hasFlat && skel) {
    const m = garment.matrixWorld.elements;
    const bi = garment.bindMatrixInverse.elements;
    mulInto(flatA, 0, m, bi);
    for (let bIdx = 0; bIdx < boneCount; bIdx += 1) {
      const bone = skel.bones[bIdx];
      const inv = skel.boneInverses[bIdx];
      if (!bone || !inv) {
        for (let e = 0; e < 16; e += 1) combinedScratch[bIdx * 16 + e] = Number.NaN;
        continue;
      }
      mulInto(combinedScratch, bIdx * 16, bone.matrixWorld.elements, inv.elements);
    }
  } else if (count > 0) {
    // Old code called the oracle here, which throws without skeleton/attributes.
    ensureRest(garment, rest);
    return { ...base, status: "infeasible", refusal: "getVertexPosition unavailable; rest restored" };
  }
  const bindE = garment.bindMatrix.elements;

  const pendingIndex = new Int32Array(Math.max(0, count));
  const pendingPlane = new Int32Array(Math.max(0, count));
  const pendingLift = new Float64Array(Math.max(0, count));
  const pendingWorld = new Float64Array(Math.max(0, count) * 3);
  let pendingCount = 0;

  for (let i = 0; i < count; i += 1) {
    // Exact three.js applyBoneTransform arithmetic on rest bytes (no allocation).
    const w0 = skinIndexAttr && skinWeightAttr ? skinWeightAttr.getX(i) : Number.NaN;
    const w1 = skinWeightAttr ? skinWeightAttr.getY(i) : Number.NaN;
    const w2 = skinWeightAttr ? skinWeightAttr.getZ(i) : Number.NaN;
    const w3 = skinWeightAttr ? skinWeightAttr.getW(i) : Number.NaN;
    const r0 = skinIndexAttr ? skinIndexAttr.getX(i) : Number.NaN;
    const r1 = skinIndexAttr ? skinIndexAttr.getY(i) : Number.NaN;
    const r2 = skinIndexAttr ? skinIndexAttr.getZ(i) : Number.NaN;
    const r3 = skinIndexAttr ? skinIndexAttr.getW(i) : Number.NaN;
    const rx = rest[i * 3] ?? 0;
    const ry = rest[i * 3 + 1] ?? 0;
    const rz = rest[i * 3 + 2] ?? 0;
    const bx = (bindE[0] ?? 0) * rx + (bindE[4] ?? 0) * ry + (bindE[8] ?? 0) * rz + (bindE[12] ?? 0);
    const by = (bindE[1] ?? 0) * rx + (bindE[5] ?? 0) * ry + (bindE[9] ?? 0) * rz + (bindE[13] ?? 0);
    const bz = (bindE[2] ?? 0) * rx + (bindE[6] ?? 0) * ry + (bindE[10] ?? 0) * rz + (bindE[14] ?? 0);
    let ax = 0;
    let ay = 0;
    let az = 0;
    let badBone = false;
    for (let lane = 0; lane < 4; lane += 1) {
      const w = lane === 0 ? w0 : lane === 1 ? w1 : lane === 2 ? w2 : w3;
      // Three skips exact-zero lanes; anything else dereferences the bone.
      if (w === 0) continue;
      const r = lane === 0 ? r0 : lane === 1 ? r1 : lane === 2 ? r2 : r3;
      if (!Number.isInteger(r) || (r as number) < 0 || (r as number) >= boneCount || !Number.isFinite(combinedScratch[(r as number) * 16] ?? Number.NaN)) { badBone = true; break; }
      const o = (r as number) * 16;
      ax += (w as number) * ((combinedScratch[o] ?? 0) * bx + (combinedScratch[o + 4] ?? 0) * by + (combinedScratch[o + 8] ?? 0) * bz + (combinedScratch[o + 12] ?? 0));
      ay += (w as number) * ((combinedScratch[o + 1] ?? 0) * bx + (combinedScratch[o + 5] ?? 0) * by + (combinedScratch[o + 9] ?? 0) * bz + (combinedScratch[o + 13] ?? 0));
      az += (w as number) * ((combinedScratch[o + 2] ?? 0) * bx + (combinedScratch[o + 6] ?? 0) * by + (combinedScratch[o + 10] ?? 0) * bz + (combinedScratch[o + 14] ?? 0));
    }
    if (badBone) {
      ensureRest(garment, rest);
      return { ...base, status: "infeasible", refusal: "getVertexPosition unavailable; rest restored" };
    }
    // D * acc as a point (w=1), exactly like target.applyMatrix4(bindInverse/matrixWorld).
    const wx = (flatA[0] ?? 0) * ax + (flatA[4] ?? 0) * ay + (flatA[8] ?? 0) * az + (flatA[12] ?? 0);
    const wy = (flatA[1] ?? 0) * ax + (flatA[5] ?? 0) * ay + (flatA[9] ?? 0) * az + (flatA[13] ?? 0);
    const wz = (flatA[2] ?? 0) * ax + (flatA[6] ?? 0) * ay + (flatA[10] ?? 0) * az + (flatA[14] ?? 0);
    let matched = false;
    probeWorld.set(wx, wy, wz);
    for (let p = 0; p < planeCount; p += 1) {
      const contains = pContains[p];
      if (contains && !contains(probeWorld)) continue;
      matched = true;
      const gap = (pNx[p] ?? 0) * (wx - (pOx[p] ?? 0)) + (pNy[p] ?? 0) * (wy - (pOy[p] ?? 0)) + (pNz[p] ?? 0) * (wz - (pOz[p] ?? 0));
      if (gap < minGap) {
        pendingIndex[pendingCount] = i;
        pendingPlane[pendingCount] = p;
        pendingLift[pendingCount] = minGap - gap;
        pendingWorld[pendingCount * 3] = wx;
        pendingWorld[pendingCount * 3 + 1] = wy;
        pendingWorld[pendingCount * 3 + 2] = wz;
        pendingCount += 1;
      }
      break;
    }
    if (!matched) base.skippedOutsideFootprint += 1;
  }

  if (pendingCount === 0) {
    if (AT_REST.get(garment) === true) return base;
    writeRest(garment, rest);
    return base;
  }
  let worst = -Infinity;
  for (let k = 0; k < pendingCount; k += 1) if ((pendingLift[k] ?? -Infinity) > worst) worst = pendingLift[k] ?? worst;
  base.maxLiftMeters = worst;
  if (worst > maxLift) {
    ensureRest(garment, rest);
    return { ...base, status: "infeasible", refusal: `required lift ${worst.toFixed(4)} m exceeds budget ${maxLift.toFixed(4)} m; rest restored` };
  }
  const next = new Float32Array(rest);
  for (let k = 0; k < pendingCount; k += 1) {
    const index = pendingIndex[k] ?? 0;
    const total = totalMatrix(garment, index);
    if (!total) {
      ensureRest(garment, rest);
      return { ...base, status: "infeasible", refusal: `unsupported skin weights at vertex ${index}; rest restored` };
    }
    const det = total.determinant();
    if (!Number.isFinite(det) || Math.abs(det) < 1e-12) {
      ensureRest(garment, rest);
      return { ...base, status: "infeasible", refusal: `singular skin transform at vertex ${index}; rest restored` };
    }
    const plane = planes[pendingPlane[k] ?? 0]!;
    scratchTarget.set(pendingWorld[k * 3] ?? 0, pendingWorld[k * 3 + 1] ?? 0, pendingWorld[k * 3 + 2] ?? 0);
    scratchTarget.addScaledVector(plane.normal, pendingLift[k] ?? 0);
    total.invert();
    // applyMatrix4 on a POSITION preserves magnitude; never transformDirection a displacement.
    const local = scratchTarget.applyMatrix4(total);
    if (!correctionFinite(local)) {
      ensureRest(garment, rest);
      return { ...base, status: "infeasible", refusal: `non-finite correction at vertex ${index}; rest restored` };
    }
    next[index * 3] = local.x;
    next[index * 3 + 1] = local.y;
    next[index * 3 + 2] = local.z;
  }
  // Local positions alone decide normals: skip upload when nothing moved.
  const live = garment.geometry.getAttribute("position");
  let moved = false;
  for (let i = 0; i < count; i += 1) {
    if (Math.abs((next[i * 3] ?? 0) - live.getX(i)) > 1e-7 || Math.abs((next[i * 3 + 1] ?? 0) - live.getY(i)) > 1e-7 || Math.abs((next[i * 3 + 2] ?? 0) - live.getZ(i)) > 1e-7) { moved = true; break; }
  }
  if (!moved) {
    AT_REST.set(garment, false);
    return { ...base, correctedVertices: pendingCount, status: "corrected" };
  }
  for (let i = 0; i < count; i += 1) live.setXYZ(i, next[i * 3] ?? 0, next[i * 3 + 1] ?? 0, next[i * 3 + 2] ?? 0);
  live.needsUpdate = true;
  garment.geometry.computeVertexNormals();
  garment.geometry.computeBoundingSphere();
  garment.geometry.computeBoundingBox();
  AT_REST.set(garment, false);
  return { ...base, correctedVertices: pendingCount, status: "corrected" };
}
