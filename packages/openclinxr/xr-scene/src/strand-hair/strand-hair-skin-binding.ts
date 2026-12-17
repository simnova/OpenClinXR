/**
 * Sparse skin attachment for scalp-bound short hair (A12, corrected in A13).
 *
 * A static short groom is parented rigidly to the head bone, but its nape
 * roots were fitted to the combined head-plus-neck skin surface. When the
 * neck moves relative to the head, neck-weighted skin slides under the
 * frozen roots. This binding associates each relevant guide root once (at
 * attachment) with its closest bind triangle on that surface, then every
 * frame translates the whole guide so its root sits ON the posed anchor:
 * delta = anchorPosed - rootRest, always recomputed from the immutable
 * rest guides. The authored guide shape is unchanged; only the rigid
 * translation differs from A12 (which preserved the root-to-anchor bind
 * offset — wrong when the runtime mesh triangulation differs from the raw
 * GLB the roots were fitted to). A root already on the surface sees a
 * negligible correction at bind. Only cached anchor vertices are evaluated,
 * through current bone transforms; there is no per-frame allocation,
 * triangle search or accumulation.
 */

import { Matrix4, type Object3D, type SkinnedMesh, Vector3 } from "three";
import type { StrandHairData } from "./strand-hair-file.js";

/** Distant guide roots are rejected rather than bound to a far triangle. */
export const SKIN_BIND_MAX_ANCHOR_DISTANCE_M = 0.01;
/** Anchors whose barycentric head weight reaches this are rigid in groom space. */
export const SKIN_BIND_RIGID_HEAD_WEIGHT = 0.99;

export type StrandHairSkinBindingStats = {
  boundGuideCount: number;
  boundGuides: number[];
  uniqueSkinVertexCount: number;
  surfaceTriangleCount: number;
  meshCount: number;
  initializationMs: number;
  /** Bound guides per input mesh index (anchor triangle mesh). */
  anchorGuideCountsByMesh: number[];
  /** Median/p95 root-to-anchor distance over bound guides, metres. */
  anchorDistanceMedianM: number;
  anchorDistanceP95M: number;
};

export type StrandHairSkinBinding = {
  /** Rewrite bound guides in `guideData` as rest + (anchorPosed - rootRest). True when the delta changed (always true on the first call). */
  apply: (guideData: Float32Array, restHeadLocal: Float32Array) => boolean;
  readonly stats: StrandHairSkinBindingStats;
};

export type StrandHairSkinBindingInput = {
  data: StrandHairData;
  meshes: readonly SkinnedMesh[];
  headBoneName: string;
  /** Constant bind-pose conversion into groom space (see headTriangles). */
  boneToGroom: Matrix4;
  groomObject: Object3D;
};

/** Closest point on triangle ABC to P with barycentric weights, Ericson region tests. */
function closestTriangleBarycentric(
  px: number, py: number, pz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
): [number, number, number, number] {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return [1, 0, 0, apx * apx + apy * apy + apz * apz];
  const bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return [0, 1, 0, bpx * bpx + bpy * bpy + bpz * bpz];
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    const dx = apx - abx * v, dy = apy - aby * v, dz = apz - abz * v;
    return [1 - v, v, 0, dx * dx + dy * dy + dz * dz];
  }
  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return [0, 0, 1, cpx * cpx + cpy * cpy + cpz * cpz];
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    const dx = apx - acx * w, dy = apy - acy * w, dz = apz - acz * w;
    return [1 - w, 0, w, dx * dx + dy * dy + dz * dz];
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
    const dx = bpx + (cx - bx) * w, dy = bpy + (cy - by) * w, dz = bpz + (cz - bz) * w;
    return [0, 1 - w, w, dx * dx + dy * dy + dz * dz];
  }
  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  const dx = apx - (abx * v + acx * w);
  const dy = apy - (aby * v + acy * w);
  const dz = apz - (abz * v + acz * w);
  return [1 - v - w, v, w, dx * dx + dy * dy + dz * dz];
}

type JointSlot = {
  meshIndex: number;
  bone: Object3D;
  boneInverse: Matrix4;
  matrix: Matrix4;
};


function medianOf(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] as number;
}
function percentileOf(values: number[], q: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))] as number;
}

/** Bind scalp-bound short-hair guides to the deforming head-plus-neck skin, or null. */
export function createStrandHairSkinBinding(input: StrandHairSkinBindingInput): StrandHairSkinBinding | null {
  const started = typeof performance !== "undefined" ? performance.now() : 0;
  const { data, meshes, headBoneName, boneToGroom, groomObject } = input;
  if (meshes.length === 0 || data.guideCount === 0) return null;

  // --- Bind surface: triangles whose every vertex has head+neck weight > 0.5,
  // in groom space through the same conversion headTriangles() uses.
  const recordKey = new Map<string, number>();
  const recordMesh: number[] = [];
  const recordVertex: number[] = [];
  const recordHeadW: number[] = [];
  const recordQ: number[] = []; // bindMatrix * position
  const recordBindGroom: number[] = [];
  const recordSlots: number[][] = [];
  const recordSlotWeights: number[][] = [];
  const slots: JointSlot[] = [];
  const slotByKey = new Map<string, number>();
  const triangles: number[] = [];
  const tmpV = new Vector3();

  const slotFor = (meshIndex: number, joint: number, mesh: SkinnedMesh): number => {
    const key = `${meshIndex}:${joint}`;
    let slot = slotByKey.get(key);
    if (slot === undefined) {
      const bone = mesh.skeleton.bones[joint];
      const boneInverse = mesh.skeleton.boneInverses[joint];
      if (!bone || !boneInverse) return -1;
      slot = slots.length;
      slotByKey.set(key, slot);
      slots.push({ meshIndex, bone, boneInverse, matrix: new Matrix4() });
    }
    return slot;
  };

  meshes.forEach((mesh, meshIndex) => {
    const skeleton = mesh.skeleton;
    if (!skeleton) return;
    const headIdx = skeleton.bones.findIndex((b) => b.name === headBoneName);
    const headInverse = skeleton.boneInverses[headIdx];
    const position = mesh.geometry.getAttribute("position");
    const joints = mesh.geometry.getAttribute("skinIndex");
    const weights = mesh.geometry.getAttribute("skinWeight");
    const index = mesh.geometry.getIndex();
    if (headIdx < 0 || !headInverse || !position || !joints || !weights) return;
    const neckIdxs = new Set<number>();
    skeleton.bones.forEach((b, i) => {
      if (b.name.toLowerCase().startsWith("neck")) neckIdxs.add(i);
    });
    const toGroom = boneToGroom.clone().multiply(headInverse).multiply(mesh.bindMatrix);
    const headW = new Float32Array(position.count);
    const neckW = new Float32Array(position.count);
    for (let i = 0; i < position.count; i++) {
      let h = 0;
      let n = 0;
      for (let k = 0; k < 4; k++) {
        const j = joints.getComponent(i, k);
        const w = weights.getComponent(i, k);
        if (j === headIdx) h += w;
        else if (neckIdxs.has(j)) n += w;
      }
      headW[i] = h;
      neckW[i] = n;
    }
    const recordFor = (vi: number): number => {
      const key = `${meshIndex}:${vi}`;
      let rec = recordKey.get(key);
      if (rec !== undefined) return rec;
      rec = recordMesh.length;
      recordKey.set(key, rec);
      recordMesh.push(meshIndex);
      recordVertex.push(vi);
      recordHeadW.push(headW[vi] as number);
      tmpV.fromBufferAttribute(position, vi).applyMatrix4(mesh.bindMatrix);
      recordQ.push(tmpV.x, tmpV.y, tmpV.z);
      tmpV.fromBufferAttribute(position, vi).applyMatrix4(toGroom);
      recordBindGroom.push(tmpV.x, tmpV.y, tmpV.z);
      const recSlots: number[] = [];
      const recWeights: number[] = [];
      for (let k = 0; k < 4; k++) {
        const w = weights.getComponent(vi, k);
        if (w === 0) continue;
        const slot = slotFor(meshIndex, joints.getComponent(vi, k), mesh);
        if (slot >= 0) {
          recSlots.push(slot);
          recWeights.push(w);
        }
      }
      recordSlots.push(recSlots);
      recordSlotWeights.push(recWeights);
      return rec;
    };
    const nIdx = index ? index.count : position.count;
    for (let t = 0; t + 2 < nIdx; t += 3) {
      const ia = index ? index.getX(t) : t;
      const ib = index ? index.getX(t + 1) : t + 1;
      const ic = index ? index.getX(t + 2) : t + 2;
      if (!((headW[ia]! + neckW[ia]!) > 0.5 && (headW[ib]! + neckW[ib]!) > 0.5 && (headW[ic]! + neckW[ic]!) > 0.5)) continue;
      triangles.push(recordFor(ia), recordFor(ib), recordFor(ic));
    }
  });

  const triCount = triangles.length / 3;
  if (triCount === 0) return null;
  const bindGroom = Float32Array.from(recordBindGroom);
  const qPos = Float32Array.from(recordQ);
  const headWeights = Float32Array.from(recordHeadW);
  const triVerts = Int32Array.from(triangles);

  // --- Spatial grid over bind triangles (insertion by AABB overlap).
  const cell = SKIN_BIND_MAX_ANCHOR_DISTANCE_M;
  const grid = new Map<string, number[]>();
  for (let t = 0; t < triCount; t++) {
    let loX = Infinity, loY = Infinity, loZ = Infinity;
    let hiX = -Infinity, hiY = -Infinity, hiZ = -Infinity;
    for (let k = 0; k < 3; k++) {
      const r = (triVerts[t * 3 + k] as number) * 3;
      loX = Math.min(loX, bindGroom[r]!); hiX = Math.max(hiX, bindGroom[r]!);
      loY = Math.min(loY, bindGroom[r + 1]!); hiY = Math.max(hiY, bindGroom[r + 1]!);
      loZ = Math.min(loZ, bindGroom[r + 2]!); hiZ = Math.max(hiZ, bindGroom[r + 2]!);
    }
    for (let cx = Math.floor(loX / cell); cx <= Math.floor(hiX / cell); cx++) {
      for (let cy = Math.floor(loY / cell); cy <= Math.floor(hiY / cell); cy++) {
        for (let cz = Math.floor(loZ / cell); cz <= Math.floor(hiZ / cell); cz++) {
          const key = `${cx},${cy},${cz}`;
          const list = grid.get(key);
          if (list) list.push(t);
          else grid.set(key, [t]);
        }
      }
    }
  }

  // --- Associate guide roots once: closest bind triangle + barycentric.
  // A13: the association records each root's rest position; per frame the
  // root is placed on the posed anchor (delta = anchorPosed - rootRest), so
  // any bind offset against a differently-triangulated runtime mesh is
  // corrected rather than preserved.
  const pointsPerGuide = data.pointsPerGuide;
  const maxDist2 = SKIN_BIND_MAX_ANCHOR_DISTANCE_M * SKIN_BIND_MAX_ANCHOR_DISTANCE_M;
  const seen = new Int32Array(triCount).fill(-1);
  let queryId = 0;
  type BoundGuide = {
    guide: number;
    corners: [number, number, number];
    bary: [number, number, number];
    rootRest: [number, number, number];
  };
  const bound: BoundGuide[] = [];
  const anchorDistances: number[] = [];
  const guides = data.guides;
  for (let g = 0; g < data.guideCount; g++) {
    const rootBase = g * pointsPerGuide * 4;
    const px = guides[rootBase] as number;
    const py = guides[rootBase + 1] as number;
    const pz = guides[rootBase + 2] as number;
    if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) continue;
    // Any triangle within max distance has its AABB within one cell ring.
    const cx0 = Math.floor(px / cell), cy0 = Math.floor(py / cell), cz0 = Math.floor(pz / cell);
    queryId++;
    let bestD2 = maxDist2;
    let bestTri = -1;
    let bestBary: [number, number, number] = [0, 0, 0];
    for (let cx = cx0 - 1; cx <= cx0 + 1; cx++) {
      for (let cy = cy0 - 1; cy <= cy0 + 1; cy++) {
        for (let cz = cz0 - 1; cz <= cz0 + 1; cz++) {
          const list = grid.get(`${cx},${cy},${cz}`);
          if (!list) continue;
          for (const t of list) {
            if (seen[t] === queryId) continue;
            seen[t] = queryId;
            const r0 = (triVerts[t * 3] as number) * 3;
            const r1 = (triVerts[t * 3 + 1] as number) * 3;
            const r2 = (triVerts[t * 3 + 2] as number) * 3;
            const [u, v, w, d2] = closestTriangleBarycentric(
              px, py, pz,
              bindGroom[r0]!, bindGroom[r0 + 1]!, bindGroom[r0 + 2]!,
              bindGroom[r1]!, bindGroom[r1 + 1]!, bindGroom[r1 + 2]!,
              bindGroom[r2]!, bindGroom[r2 + 1]!, bindGroom[r2 + 2]!,
            );
            if (d2 <= bestD2) {
              bestD2 = d2;
              bestTri = t;
              bestBary = [u, v, w];
            }
          }
        }
      }
    }
    if (bestTri < 0) continue;
    const corners: [number, number, number] = [
      triVerts[bestTri * 3] as number,
      triVerts[bestTri * 3 + 1] as number,
      triVerts[bestTri * 3 + 2] as number,
    ];
    const [u, v, w] = bestBary;
    const weightedHead =
      u * (headWeights[corners[0]] as number)
      + v * (headWeights[corners[1]] as number)
      + w * (headWeights[corners[2]] as number);
    if (weightedHead >= SKIN_BIND_RIGID_HEAD_WEIGHT) continue;
    bound.push({ guide: g, corners, bary: bestBary, rootRest: [px, py, pz] });
    anchorDistances.push(Math.sqrt(bestD2));
  }
  if (bound.length === 0) return null;

  // --- Compact to vertices and joint slots actually used by bound anchors.
  const usedRecord = new Map<number, number>();
  const usedRecords: number[] = [];
  for (const b of bound) {
    for (const corner of b.corners) {
      if (!usedRecord.has(corner)) {
        usedRecord.set(corner, usedRecords.length);
        usedRecords.push(corner);
      }
    }
  }
  const usedSlot = new Map<number, number>();
  const usedSlots: JointSlot[] = [];
  const remapRecordSlots: number[][] = [];
  const remapRecordWeights: number[][] = [];
  for (const rec of usedRecords) {
    const newSlots: number[] = [];
    const newWeights: number[] = [];
    (recordSlots[rec] as number[]).forEach((slot, k) => {
      let mapped = usedSlot.get(slot);
      if (mapped === undefined) {
        mapped = usedSlots.length;
        usedSlot.set(slot, mapped);
        usedSlots.push(slots[slot] as JointSlot);
      }
      newSlots.push(mapped);
      newWeights.push(recordSlotWeights[rec]![k] as number);
    });
    remapRecordSlots.push(newSlots);
    remapRecordWeights.push(newWeights);
  }
  const boundCompact = bound.map((b) => ({
    guide: b.guide,
    corners: b.corners.map((c) => usedRecord.get(c) as number) as [number, number, number],
    bary: b.bary,
    rootRest: b.rootRest,
  }));
  const usedQ = new Float32Array(usedRecords.length * 3);
  usedRecords.forEach((rec, k) => {
    usedQ[k * 3] = qPos[rec * 3] as number;
    usedQ[k * 3 + 1] = qPos[rec * 3 + 1] as number;
    usedQ[k * 3 + 2] = qPos[rec * 3 + 2] as number;
  });
  const usedMeshIndexes = [...new Set(usedRecords.map((r) => recordMesh[r] as number))];
  const baseByMesh = new Map<number, Matrix4>();
  for (const mi of usedMeshIndexes) baseByMesh.set(mi, new Matrix4());

  const groomInv = new Matrix4();
  const tmpMat = new Matrix4();
  const posed = new Float32Array(usedRecords.length * 3);
  // Float64: displacement is computed in double precision; a Float32 store
  // would make every identical frame compare as changed. NaN-initialised so
  // the first apply always reports changed: the surface correction must
  // reach the first texture upload even at bind pose.
  const lastDisp = new Float64Array(boundCompact.length * 3).fill(Number.NaN);

  const apply = (guideData: Float32Array, restHeadLocal: Float32Array): boolean => {
    groomObject.updateWorldMatrix(true, false);
    for (const slot of usedSlots) slot.bone.updateWorldMatrix(true, false);
    // SkinnedMesh.updateMatrixWorld (not Object3D.updateWorldMatrix) refreshes
    // bindMatrixInverse, which the combined matrices below must see current.
    for (const mi of usedMeshIndexes) (meshes[mi] as SkinnedMesh).updateMatrixWorld(true);
    groomObject.updateWorldMatrix(true, false);
    groomInv.copy(groomObject.matrixWorld).invert();
    for (const mi of usedMeshIndexes) {
      const mesh = meshes[mi] as SkinnedMesh;
      (baseByMesh.get(mi) as Matrix4)
        .multiplyMatrices(groomInv, mesh.matrixWorld)
        .multiply(mesh.bindMatrixInverse);
    }
    for (const slot of usedSlots) {
      tmpMat.multiplyMatrices(slot.bone.matrixWorld, slot.boneInverse);
      slot.matrix.multiplyMatrices(baseByMesh.get(slot.meshIndex) as Matrix4, tmpMat);
    }
    for (let k = 0; k < usedRecords.length; k++) {
      const qx = usedQ[k * 3] as number;
      const qy = usedQ[k * 3 + 1] as number;
      const qz = usedQ[k * 3 + 2] as number;
      let x = 0, y = 0, z = 0;
      const recSlots = remapRecordSlots[k] as number[];
      const recWeights = remapRecordWeights[k] as number[];
      for (let s = 0; s < recSlots.length; s++) {
        const e = (usedSlots[recSlots[s] as number] as JointSlot).matrix.elements;
        const w = recWeights[s] as number;
        x += w * ((e[0] as number) * qx + (e[4] as number) * qy + (e[8] as number) * qz + (e[12] as number));
        y += w * ((e[1] as number) * qx + (e[5] as number) * qy + (e[9] as number) * qz + (e[13] as number));
        z += w * ((e[2] as number) * qx + (e[6] as number) * qy + (e[10] as number) * qz + (e[14] as number));
      }
      posed[k * 3] = x;
      posed[k * 3 + 1] = y;
      posed[k * 3 + 2] = z;
    }
    let changed = false;
    boundCompact.forEach((b, bi) => {
      const [u, v, w] = b.bary;
      const c0 = b.corners[0] * 3, c1 = b.corners[1] * 3, c2 = b.corners[2] * 3;
      const dx = u * (posed[c0] as number) + v * (posed[c1] as number) + w * (posed[c2] as number) - b.rootRest[0];
      const dy = u * (posed[c0 + 1] as number) + v * (posed[c1 + 1] as number) + w * (posed[c2 + 1] as number) - b.rootRest[1];
      const dz = u * (posed[c0 + 2] as number) + v * (posed[c1 + 2] as number) + w * (posed[c2 + 2] as number) - b.rootRest[2];
      const o = bi * 3;
      if (lastDisp[o] !== dx || lastDisp[o + 1] !== dy || lastDisp[o + 2] !== dz) {
        changed = true;
        lastDisp[o] = dx;
        lastDisp[o + 1] = dy;
        lastDisp[o + 2] = dz;
      }
      const base = b.guide * pointsPerGuide * 4;
      for (let i = 0; i < pointsPerGuide; i++) {
        const p = base + i * 4;
        guideData[p] = (restHeadLocal[p] as number) + dx;
        guideData[p + 1] = (restHeadLocal[p + 1] as number) + dy;
        guideData[p + 2] = (restHeadLocal[p + 2] as number) + dz;
        guideData[p + 3] = restHeadLocal[p + 3] as number;
      }
    });
    return changed;
  };

  const anchorGuideCountsByMesh = new Array<number>(meshes.length).fill(0);
  for (const b of bound) {
    const mi = recordMesh[b.corners[0]] as number;
    anchorGuideCountsByMesh[mi] = (anchorGuideCountsByMesh[mi] as number) + 1;
  }
  const stats: StrandHairSkinBindingStats = {
    boundGuideCount: boundCompact.length,
    boundGuides: boundCompact.map((b) => b.guide),
    uniqueSkinVertexCount: usedRecords.length,
    surfaceTriangleCount: triCount,
    meshCount: meshes.length,
    initializationMs: typeof performance !== "undefined" ? Math.max(0, performance.now() - started) : 0,
    anchorGuideCountsByMesh,
    anchorDistanceMedianM: medianOf(anchorDistances),
    anchorDistanceP95M: percentileOf(anchorDistances, 0.95),
  };
  return { apply, stats };
}
