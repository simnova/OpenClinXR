import { Bone, BufferGeometry, Float32BufferAttribute, Matrix4, MeshBasicMaterial, Skeleton, SkinnedMesh, Uint16BufferAttribute, Vector3 } from "three";
import { describe, expect, it } from "vitest";
import { correctGarmentAgainstSupport, type GarmentSupportPlane } from "@xr-pose-lib/ward-garment";

// Independent oracle: actual Three skinned world position (inlined here; the
// production module no longer publishes a test-only copy of it).
function skinnedWorld(mesh: SkinnedMesh, index: number, out: Vector3): Vector3 {
  const m = mesh as SkinnedMesh & { getVertexPosition?: (i: number, t: Vector3) => Vector3 };
  if (typeof m.getVertexPosition !== "function") throw new Error("getVertexPosition unavailable");
  const local = new Vector3();
  m.getVertexPosition(index, local);
  return out.copy(local).applyMatrix4(mesh.matrixWorld);
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeStrip(): SkinnedMesh {
  const bones = [new Bone(), new Bone()];
  bones[0]!.name = "strip0";
  bones[1]!.name = "strip1";
  bones[0]!.add(bones[1]!);
  bones[1]!.position.set(0.05, 0, 0);
  const count = 32;
  const positions: number[] = [];
  const skinIndices: number[] = [];
  const skinWeights: number[] = [];
  for (let i = 0; i < count; i += 1) {
    const x = (i % 8) * 0.01;
    const y = Math.floor(i / 8) * 0.004;
    positions.push(x, y, 0);
    const blend = (i % 4) / 4;
    skinIndices.push(0, 1, 0, 0);
    skinWeights.push(1 - blend * 0.5, blend * 0.5, 0, 0);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
  geometry.setAttribute("skinIndex", new Uint16BufferAttribute(skinIndices, 4));
  geometry.setAttribute("skinWeight", new Float32BufferAttribute(skinWeights, 4));
  const mesh = new SkinnedMesh(geometry, new MeshBasicMaterial());
  mesh.name = "openclinxr_real_garment_test_strip";
  mesh.add(bones[0]!);
  mesh.bind(new Skeleton(bones));
  mesh.updateMatrixWorld(true);
  return mesh;
}

function poseStrip(mesh: SkinnedMesh, rand: () => number): void {
  const bones = mesh.skeleton.bones;
  bones[0]!.position.set(0, (rand() - 0.5) * 0.02, (rand() - 0.5) * 0.01);
  bones[0]!.rotation.set((rand() - 0.5) * 0.2, 0, (rand() - 0.5) * 0.2);
  bones[1]!.position.set(0.05, (rand() - 0.5) * 0.03, (rand() - 0.5) * 0.01);
  bones[1]!.rotation.set((rand() - 0.5) * 0.4, 0, (rand() - 0.5) * 0.4);
  mesh.updateMatrixWorld(true);
  mesh.skeleton.update();
}

function copyPose(from: SkinnedMesh, to: SkinnedMesh): void {
  const a = from.skeleton.bones;
  const b = to.skeleton.bones;
  for (let i = 0; i < a.length; i += 1) {
    b[i]!.position.copy(a[i]!.position);
    b[i]!.quaternion.copy(a[i]!.quaternion);
  }
  to.updateMatrixWorld(true);
  to.skeleton.update();
}

// Old algorithm written inline from the skinned-world oracle (pre-optimization behaviour).
const legacyBaseline = new WeakMap<object, Float32Array>();
const legacyCloned = new WeakSet<object>();
function legacyRest(mesh: SkinnedMesh): Float32Array | null {
  const pos = mesh.geometry.getAttribute("position");
  if (!pos) return null;
  const hit = legacyBaseline.get(mesh);
  if (hit && hit.length === pos.count * 3) return hit;
  const rest = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i += 1) { rest[i * 3] = pos.getX(i); rest[i * 3 + 1] = pos.getY(i); rest[i * 3 + 2] = pos.getZ(i); }
  legacyBaseline.set(mesh, rest);
  return rest;
}
function legacyRestore(mesh: SkinnedMesh, rest: Float32Array): void {
  const pos = mesh.geometry.getAttribute("position");
  for (let i = 0; i < pos.count; i += 1) pos.setXYZ(i, rest[i * 3] ?? 0, rest[i * 3 + 1] ?? 0, rest[i * 3 + 2] ?? 0);
  pos.needsUpdate = true;
  mesh.geometry.computeVertexNormals();
  mesh.geometry.computeBoundingSphere();
  mesh.geometry.computeBoundingBox();
}
function legacyTotal(mesh: SkinnedMesh, index: number): Matrix4 | null {
  const skinIndex = mesh.geometry.getAttribute("skinIndex") as unknown as { getX(i: number): number; getY(i: number): number; getZ(i: number): number; getW(i: number): number } | undefined;
  const skinWeight = mesh.geometry.getAttribute("skinWeight") as unknown as { getX(i: number): number; getY(i: number): number; getZ(i: number): number; getW(i: number): number } | undefined;
  const skel = mesh.skeleton;
  if (!skinIndex || !skinWeight || !skel || !skel.boneInverses) return null;
  const boneCount = skel.bones.length;
  let wSum = 0;
  const w = [0, 0, 0, 0];
  const b = [0, 0, 0, 0];
  for (let lane = 0; lane < 4; lane += 1) {
    const wt = lane === 0 ? skinWeight.getX(index) : lane === 1 ? skinWeight.getY(index) : lane === 2 ? skinWeight.getZ(index) : skinWeight.getW(index);
    const raw = lane === 0 ? skinIndex.getX(index) : lane === 1 ? skinIndex.getY(index) : lane === 2 ? skinIndex.getZ(index) : skinIndex.getW(index);
    if (!Number.isFinite(wt) || wt < 0 || !Number.isFinite(raw) || !Number.isInteger(raw) || raw < 0 || raw >= boneCount) return null;
    w[lane] = wt; b[lane] = raw; wSum += wt;
  }
  if (!Number.isFinite(wSum) || Math.abs(wSum - 1) > 1e-3) return null;
  const acc = new Matrix4();
  let first = true;
  const term = new Matrix4();
  for (let lane = 0; lane < 4; lane += 1) {
    const weight = w[lane] ?? 0;
    if (weight === 0) continue;
    const bone = skel.bones[b[lane] ?? 0];
    const inv = skel.boneInverses[b[lane] ?? 0];
    if (!bone || !inv) return null;
    term.copy(inv).premultiply(bone.matrixWorld);
    term.multiplyScalar(weight);
    if (first) { acc.copy(term); first = false; }
    else for (let e = 0; e < 16; e += 1) acc.elements[e] = (acc.elements[e] ?? 0) + (term.elements[e] ?? 0);
  }
  if (first) return null;
  return new Matrix4().copy(mesh.bindMatrix).premultiply(acc).premultiply(mesh.bindMatrixInverse).premultiply(mesh.matrixWorld);
}
function legacyCorrect(mesh: SkinnedMesh, planes: GarmentSupportPlane[], options?: { minGapMeters?: number; maxLiftMeters?: number }): { status: string; correctedVertices: number; skippedOutsideFootprint: number; maxLiftMeters: number; refusal?: string } {
  const minGap = options?.minGapMeters ?? 0.002;
  const maxLift = options?.maxLiftMeters ?? 0.25;
  const base = { mesh: mesh.name, correctedVertices: 0, skippedOutsideFootprint: 0, maxLiftMeters: 0, status: "clear" as const };
  const position = mesh.geometry.getAttribute("position");
  if (!position) return base;
  if (!legacyCloned.has(mesh)) { mesh.geometry = mesh.geometry.clone(); legacyCloned.add(mesh); }
  const rest = legacyRest(mesh);
  if (!rest) return base;
  legacyRestore(mesh, rest);
  mesh.updateMatrixWorld(true);
  mesh.skeleton?.update?.();
  const world = new Vector3();
  const pending: Array<{ index: number; lift: number; plane: GarmentSupportPlane }> = [];
  for (let i = 0; i < position.count; i += 1) {
    try { skinnedWorld(mesh, i, world); } catch { return { ...base, status: "infeasible", refusal: "getVertexPosition unavailable; rest restored" }; }
    let matched = false;
    for (const plane of planes) {
      if (plane.contains && !plane.contains(world)) continue;
      matched = true;
      const gap = plane.normal.dot(world.clone().sub(plane.origin));
      if (gap < minGap) pending.push({ index: i, lift: minGap - gap, plane });
      break;
    }
    if (!matched) base.skippedOutsideFootprint += 1;
  }
  if (pending.length === 0) { mesh.updateMatrixWorld(true); return base; }
  let worst = -Infinity;
  for (const p of pending) if (p.lift > worst) worst = p.lift;
  base.maxLiftMeters = worst;
  if (worst > maxLift) {
    legacyRestore(mesh, rest);
    mesh.updateMatrixWorld(true);
    return { ...base, status: "infeasible", refusal: `required lift ${worst.toFixed(4)} m exceeds budget ${maxLift.toFixed(4)} m; rest restored` };
  }
  const posAttr = mesh.geometry.getAttribute("position");
  const tmp = new Vector3();
  for (const row of pending) {
    const total = legacyTotal(mesh, row.index);
    if (!total) {
      legacyRestore(mesh, rest);
      mesh.updateMatrixWorld(true);
      return { ...base, status: "infeasible", refusal: `unsupported skin weights at vertex ${row.index}; rest restored` };
    }
    const det = total.determinant();
    if (!Number.isFinite(det) || Math.abs(det) < 1e-12) {
      legacyRestore(mesh, rest);
      mesh.updateMatrixWorld(true);
      return { ...base, status: "infeasible", refusal: `singular skin transform at vertex ${row.index}; rest restored` };
    }
    skinnedWorld(mesh, row.index, tmp);
    const target = tmp.addScaledVector(row.plane.normal, row.lift);
    total.invert();
    const local = target.applyMatrix4(total);
    if (!(Number.isFinite(local.x) && Number.isFinite(local.y) && Number.isFinite(local.z) && local.length() < 10)) {
      legacyRestore(mesh, rest);
      mesh.updateMatrixWorld(true);
      return { ...base, status: "infeasible", refusal: `non-finite correction at vertex ${row.index}; rest restored` };
    }
    posAttr.setXYZ(row.index, local.x, local.y, local.z);
  }
  posAttr.needsUpdate = true;
  mesh.updateMatrixWorld(true);
  mesh.geometry.computeVertexNormals();
  mesh.geometry.computeBoundingSphere();
  mesh.geometry.computeBoundingBox();
  return { ...base, correctedVertices: pending.length, status: "corrected" };
}

function localBytes(mesh: SkinnedMesh): Float32Array {
  const pos = mesh.geometry.getAttribute("position");
  const out = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i += 1) { out[i * 3] = pos.getX(i); out[i * 3 + 1] = pos.getY(i); out[i * 3 + 2] = pos.getZ(i); }
  return out;
}

describe("ward garment fast path matches legacy oracle path", () => {
  it("matches legacy positions, counts and statuses over 50 random poses and skips re-upload", () => {
    const planes: GarmentSupportPlane[] = [{ origin: new Vector3(0, -0.004, 0), normal: new Vector3(0, 1, 0) }];
    const rand = mulberry32(20261214);
    for (let pose = 0; pose < 50; pose += 1) {
      const fresh = makeStrip();
      poseStrip(fresh, rand);
      const meshNew = makeStrip();
      const meshOld = makeStrip();
      copyPose(fresh, meshNew);
      copyPose(fresh, meshOld);
      const resultNew = correctGarmentAgainstSupport(meshNew, planes);
      const resultOld = legacyCorrect(meshOld, planes);
      expect(resultNew.status).toBe(resultOld.status);
      expect(resultNew.correctedVertices).toBe(resultOld.correctedVertices);
      expect(resultNew.skippedOutsideFootprint).toBe(resultOld.skippedOutsideFootprint);
      expect(resultNew.maxLiftMeters).toBeCloseTo(resultOld.maxLiftMeters, 9);
      if (resultNew.refusal ?? resultOld.refusal) expect(resultNew.refusal).toBe(resultOld.refusal);
      const a = localBytes(meshNew);
      const b = localBytes(meshOld);
      let worst = 0;
      for (let i = 0; i < a.length; i += 1) worst = Math.max(worst, Math.abs((a[i] ?? 0) - (b[i] ?? 0)));
      expect(worst).toBeLessThan(1e-5);
      // Second identical call must not bump the position version.
      const pos = meshNew.geometry.getAttribute("position") as unknown as { version: number };
      const before = pos.version;
      const again = correctGarmentAgainstSupport(meshNew, planes);
      expect(again.status).toBe(resultNew.status);
      expect((meshNew.geometry.getAttribute("position") as unknown as { version: number }).version).toBe(before);
    }
  });
});
