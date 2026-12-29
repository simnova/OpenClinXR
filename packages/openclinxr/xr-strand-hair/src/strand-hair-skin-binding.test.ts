/** Sparse skin binding (A12): short-hair guides follow the deforming skin. */

import {
  Bone,
  BufferAttribute,
  BufferGeometry,
  Group,
  Matrix4,
  MeshBasicMaterial,
  Skeleton,
  SkinnedMesh,
  Vector3,
} from "three";
import { describe, expect, it } from "vitest";
import type { StrandHairData } from "@openclinxr/xr-strand-hair";
import { createStrandHairSkinBinding } from "@openclinxr/xr-strand-hair";

// Bind layout (world = geometry positions, mesh at identity):
//   spine (0,0,0) -> neck (0,0.10,0) -> head (0,0.15,0); head world (0,0.25,0).
//   Groom space = world - head bind position (boneToGroom = identity).
// Vertices:
//   0,1 head-only posterior pair; 2 mixed head/neck; 3,7,8 neck-only lower nape;
//   4,5,6 head-only forehead. Triangles: [0,1,2] mixed, [8,7,3] neck, [4,5,6] rigid.
// Guides (groom roots): A on mixed tri, B on neck tri, C on rigid tri, D distant.
function buildActor(offsets?: { rootA?: [number, number, number]; rootB?: [number, number, number] }) {
  const spine = new Bone();
  spine.name = "spine";
  const neck = new Bone();
  neck.name = "neck";
  neck.position.set(0, 0.1, 0);
  const head = new Bone();
  head.name = "head";
  head.position.set(0, 0.15, 0);
  spine.add(neck);
  neck.add(head);
  const root = new Group();
  root.add(spine);
  root.updateMatrixWorld(true);
  const skeleton = new Skeleton([spine, neck, head]);

  const positions = new Float32Array([
    -0.06, 0.22, -0.07, // 0 head
    0.06, 0.22, -0.07, // 1 head
    0, 0.18, -0.09, // 2 head .4 / neck .6
    0, 0.12, -0.08, // 3 neck
    -0.05, 0.3, 0.06, // 4 head (forehead)
    0.05, 0.3, 0.06, // 5 head
    0, 0.34, 0.04, // 6 head
    0.06, 0.12, -0.08, // 7 neck
    -0.06, 0.12, -0.08, // 8 neck
  ]);
  // influence rows: [boneIndex x4], weights x4 (spine=0, neck=1, head=2)
  const joints = new Uint16Array([
    2, 0, 0, 0, 2, 0, 0, 0, 2, 1, 0, 0, 1, 0, 0, 0,
    2, 0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0,
  ]);
  const weights = new Float32Array([
    1, 0, 0, 0, 1, 0, 0, 0, 0.4, 0.6, 0, 0, 1, 0, 0, 0,
    1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0,
  ]);
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(positions, 3));
  geometry.setAttribute("skinIndex", new BufferAttribute(joints, 4));
  geometry.setAttribute("skinWeight", new BufferAttribute(weights, 4));
  geometry.setIndex([0, 1, 2, 8, 7, 3, 4, 5, 6]);
  const mesh = new SkinnedMesh(geometry, new MeshBasicMaterial({ name: "mpfb_skin_test" }));
  mesh.bind(skeleton, new Matrix4());
  root.add(mesh);

  const groomObject = new Group();
  head.add(groomObject);

  const headPos = new Vector3(0, 0.25, 0);
  const groom = (world: [number, number, number]): [number, number, number] =>
    [world[0] - headPos.x, world[1] - headPos.y, world[2] - headPos.z];
  const rootA0 = groom([0, (0.22 + 0.22 + 0.18) / 3, -0.0766667]);
  const rootB0 = groom([0, 0.12, -0.08]);
  const rootA: [number, number, number] = offsets?.rootA
    ? [rootA0[0] + offsets.rootA[0], rootA0[1] + offsets.rootA[1], rootA0[2] + offsets.rootA[2]]
    : rootA0;
  const rootB: [number, number, number] = offsets?.rootB
    ? [rootB0[0] + offsets.rootB[0], rootB0[1] + offsets.rootB[1], rootB0[2] + offsets.rootB[2]]
    : rootB0;
  const rootC = groom([0, (0.3 + 0.3 + 0.34) / 3, 0.0533333]);
  const roots: Array<[number, number, number]> = [rootA, rootB, rootC, [0.3, 0.3, 0.3]];
  const pointsPerGuide = 4;
  const guides = new Float32Array(roots.length * pointsPerGuide * 4);
  roots.forEach((r, g) => {
    for (let i = 0; i < pointsPerGuide; i++) {
      const b = (g * pointsPerGuide + i) * 4;
      guides[b] = r[0];
      guides[b + 1] = r[1] - 0.004 * i;
      guides[b + 2] = r[2] - 0.003 * i;
      guides[b + 3] = i / (pointsPerGuide - 1);
    }
  });
  const data = { guideCount: roots.length, pointsPerGuide, guides } as unknown as StrandHairData;
  return { root, spine, neck, head, mesh, groomObject, data, guides, pointsPerGuide };
}

function makeBinding(actor: ReturnType<typeof buildActor>) {
  const binding = createStrandHairSkinBinding({
    data: actor.data,
    meshes: [actor.mesh],
    headBoneName: "head",
    boneToGroom: new Matrix4(),
    groomObject: actor.groomObject,
  });
  if (!binding) throw new Error("expected a skin binding");
  return binding;
}

/** Posed anchor displacement in groom space computed through three's own skinning. */
function expectedAnchorDisp(actor: ReturnType<typeof buildActor>, tri: number[], bary: number[]): [number, number, number] {
  actor.root.updateMatrixWorld(true);
  actor.mesh.updateMatrixWorld(true);
  actor.groomObject.updateWorldMatrix(true, false);
  const groomInv = new Matrix4().copy(actor.groomObject.matrixWorld).invert();
  const tmp = new Vector3();
  const posed = tri.map((vi, k) => {
    actor.mesh.getVertexPosition(vi, tmp);
    tmp.applyMatrix4(actor.mesh.matrixWorld).applyMatrix4(groomInv);
    return [tmp.x, tmp.y, tmp.z] as const;
  });
  const bind = tri.map((vi) => {
    const pos = actor.mesh.geometry.getAttribute("position");
    const v = new Vector3().fromBufferAttribute(pos, vi);
    return [v.x, v.y - 0.25, v.z] as const;
  });
  return ([0, 1, 2] as const).map((ax) =>
    bary.reduce((s, w, k) => s + w * (posed[k]![ax] - bind[k]![ax]), 0)) as unknown as [number, number, number];
}

function guideDisp(out: Float32Array, rest: Float32Array, g: number, pointsPerGuide = 4): [number, number, number] {
  const b = g * pointsPerGuide * 4;
  return [out[b]! - rest[b]!, out[b + 1]! - rest[b + 1]!, out[b + 2]! - rest[b + 2]!];
}

describe("createStrandHairSkinBinding association", () => {
  it("leaves a root rigid once its skin is 99% head", () => {
    // On triangle [0,1,2] the head share is 1 - 0.6 * w2, with w2 the weight of the mixed corner.
    const rootAt = (headShare: number): [number, number, number] => {
      const w2 = (1 - headShare) / 0.6;
      return [0, -0.04 * (w2 - 1 / 3), -0.02 * (w2 - 1 / 3)];
    };
    expect([...makeBinding(buildActor({ rootA: rootAt(0.98) })).stats.boundGuides]).toEqual([0, 1]);
    expect([...makeBinding(buildActor({ rootA: rootAt(0.995) })).stats.boundGuides]).toEqual([1]);
  });

  it("binds a root 9 mm off the skin and not one 11 mm off", () => {
    // Along the normal of triangle [0,1,2].
    const off = (metres: number): [number, number, number] => [0, metres / Math.sqrt(5), (-2 * metres) / Math.sqrt(5)];
    expect([...makeBinding(buildActor({ rootA: off(0.009) })).stats.boundGuides]).toEqual([0, 1]);
    expect([...makeBinding(buildActor({ rootA: off(0.011) })).stats.boundGuides]).toEqual([1]);
  });

  it("binds only non-rigid, near-surface guide roots and reports exact counts", () => {
    const actor = buildActor();
    const binding = makeBinding(actor);
    // The rigid-head weight threshold and the max anchor distance stay
    // unpublished (no outside production consumer); their behaviour is the
    // bound set asserted here — guide 2 sits on the all-head-weight rigid
    // triangle and guide 3 is distant from every surface triangle, so both
    // stay unbound while the mixed/neck guides 0 and 1 bind.
    expect(binding.stats.boundGuides).toEqual([0, 1]);
    expect(binding.stats.boundGuideCount).toBe(2);
    expect(binding.stats.surfaceTriangleCount).toBe(3);
    expect(binding.stats.uniqueSkinVertexCount).toBe(6);
    expect(binding.stats.meshCount).toBe(1);
    expect(binding.stats.initializationMs).toBeGreaterThanOrEqual(0);
  });

  it("returns null without skin meshes or a head bone", () => {
    const actor = buildActor();
    expect(createStrandHairSkinBinding({
      data: actor.data, meshes: [], headBoneName: "head",
      boneToGroom: new Matrix4(), groomObject: actor.groomObject,
    })).toBeNull();
    actor.head.name = "skull";
    expect(createStrandHairSkinBinding({
      data: actor.data, meshes: [actor.mesh], headBoneName: "head",
      boneToGroom: new Matrix4(), groomObject: actor.groomObject,
    })).toBeNull();
  });
});

describe("skin binding apply", () => {
  it("is the identity at bind pose for on-surface roots, but flags the first upload", () => {
    const actor = buildActor();
    const binding = makeBinding(actor);
    const out = new Float32Array(actor.guides);
    // A13: change tracking is initialised so the first apply always reports
    // changed (the corrected texture must upload once), even at bind pose.
    expect(binding.apply(out, actor.guides)).toBe(true);
    for (let i = 0; i < out.length; i++) expect(Math.abs(out[i]! - actor.guides[i]!)).toBeLessThan(1e-7);
    expect(binding.apply(out, actor.guides)).toBe(false);
  });

  it("translates every point of a bound guide by the anchor displacement, preserving shape and W", () => {
    const actor = buildActor();
    const binding = makeBinding(actor);
    actor.head.quaternion.setFromAxisAngle(new Vector3(1, 0, 0), 0.35);
    const out = new Float32Array(actor.guides);
    expect(binding.apply(out, actor.guides)).toBe(true);
    // Guide A root sits at the mixed triangle centroid.
    const expected = expectedAnchorDisp(actor, [0, 1, 2], [1 / 3, 1 / 3, 1 / 3]);
    const disp = guideDisp(out, actor.guides, 0);
    expect(Math.hypot(...expected)).toBeGreaterThan(0.002);
    disp.forEach((v, ax) => expect(v).toBeCloseTo(expected[ax]!, 5));
    // Guide B (pure neck anchor) follows its posed anchor exactly.
    const expectedB = expectedAnchorDisp(actor, [8, 7, 3], [1 / 3, 1 / 3, 1 / 3]);
    guideDisp(out, actor.guides, 1).forEach((v, ax) => expect(v).toBeCloseTo(expectedB[ax]!, 5));
    // Shape preserved: inter-point differences unchanged; W untouched.
    for (const g of [0, 1]) {
      for (let i = 1; i < actor.pointsPerGuide; i++) {
        const b = (g * actor.pointsPerGuide + i) * 4;
        for (let ax = 0; ax < 3; ax++) {
          const before = actor.guides[b + ax]! - actor.guides[b - 4 + ax]!;
          const after = out[b + ax]! - out[b - 4 + ax]!;
          expect(after).toBeCloseTo(before, 7);
        }
        expect(out[b + 3]).toBe(actor.guides[b + 3]);
      }
    }
    // Rigid and distant guides untouched.
    for (const g of [2, 3]) {
      for (let i = 0; i < actor.pointsPerGuide * 4; i++) {
        expect(out[g * actor.pointsPerGuide * 4 + i]).toBe(actor.guides[g * actor.pointsPerGuide * 4 + i]);
      }
    }
  });

  it("does not accumulate over repeated identical updates", () => {
    const actor = buildActor();
    const binding = makeBinding(actor);
    actor.head.quaternion.setFromAxisAngle(new Vector3(1, 0, 0), 0.2);
    const once = new Float32Array(actor.guides);
    binding.apply(once, actor.guides);
    const many = new Float32Array(actor.guides);
    let changed = false;
    for (let i = 0; i < 10; i++) changed = binding.apply(many, actor.guides);
    expect(changed).toBe(false);
    for (let i = 0; i < many.length; i++) expect(many[i]).toBe(once[i]);
  });

  it("returns to rest within 0.01 mm on pose A-B-A", () => {
    const actor = buildActor();
    const binding = makeBinding(actor);
    const out = new Float32Array(actor.guides);
    const saved = actor.head.quaternion.clone();
    binding.apply(out, actor.guides);
    actor.head.quaternion.setFromAxisAngle(new Vector3(1, 0, 0), -0.3);
    binding.apply(out, actor.guides);
    actor.head.quaternion.copy(saved);
    expect(binding.apply(out, actor.guides)).toBe(true);
    for (let i = 0; i < out.length; i++) expect(Math.abs(out[i]! - actor.guides[i]!)).toBeLessThan(1e-5);
  });

  it("follows the head bone when only the head moves", () => {
    const actor = buildActor();
    const binding = makeBinding(actor);
    actor.head.quaternion.setFromAxisAngle(new Vector3(1, 0, 0), 0.25);
    const out = new Float32Array(actor.guides);
    binding.apply(out, actor.guides);
    // Pure-neck anchor guide B must move against the head (groom follows head).
    const expectedB = expectedAnchorDisp(actor, [8, 7, 3], [1 / 3, 1 / 3, 1 / 3]);
    expect(Math.hypot(...expectedB)).toBeGreaterThan(0.005);
    guideDisp(out, actor.guides, 1).forEach((v, ax) => expect(v).toBeCloseTo(expectedB[ax]!, 5));
    // Rigid forehead guide stays at rest in groom space.
    for (let i = 0; i < actor.pointsPerGuide * 4; i++) {
      expect(out[2 * actor.pointsPerGuide * 4 + i]).toBe(actor.guides[2 * actor.pointsPerGuide * 4 + i]);
    }
  });

  it("gives the same groom-space displacement for a uniformly transformed and scaled actor", () => {
    const plain = buildActor();
    const plainBinding = makeBinding(plain);
    plain.head.quaternion.setFromAxisAngle(new Vector3(1, 0, 0), 0.35);
    const plainOut = new Float32Array(plain.guides);
    plainBinding.apply(plainOut, plain.guides);
    const plainDisp = guideDisp(plainOut, plain.guides, 0);

    const scaled = buildActor();
    const scaledBinding = makeBinding(scaled);
    scaled.root.position.set(1, 2, 3);
    scaled.root.scale.setScalar(2.5);
    scaled.head.quaternion.setFromAxisAngle(new Vector3(1, 0, 0), 0.35);
    const scaledOut = new Float32Array(scaled.guides);
    scaledBinding.apply(scaledOut, scaled.guides);
    guideDisp(scaledOut, scaled.guides, 0).forEach((v, ax) => expect(v).toBeCloseTo(plainDisp[ax]!, 5));
  });
});

// A13: surface attachment. The authored guide shape is immutable, but a bound
// root is placed ON its posed anchor (delta = anchorPosed - rootRest), not at
// rest + (anchorPosed - anchorBind). A root already on the surface sees no
// bind correction; a mismatched runtime mesh root is snapped to the surface.
describe("skin binding surface attachment (A13)", () => {
  // Groom-space centroids of the two bound triangles in buildActor.
  const ANCHOR_A: [number, number, number] = [0, -0.0433333, -0.0766667];
  const ANCHOR_B: [number, number, number] = [0, -0.13, -0.08];

  function rootOf(out: Float32Array, g: number, pointsPerGuide = 4): [number, number, number] {
    const b = g * pointsPerGuide * 4;
    return [out[b]!, out[b + 1]!, out[b + 2]!];
  }

  it("snaps a positively offset root onto the bind surface at bind pose", () => {
    const actor = buildActor({ rootA: [0, 0.001789, -0.003578], rootB: [0, 0.003, 0] });
    const binding = makeBinding(actor);
    const out = new Float32Array(actor.guides);
    expect(binding.apply(out, actor.guides)).toBe(true); // first upload flagged
    rootOf(out, 0).forEach((v, ax) => expect(v).toBeCloseTo(ANCHOR_A[ax]!, 6));
    rootOf(out, 1).forEach((v, ax) => expect(v).toBeCloseTo(ANCHOR_B[ax]!, 6));
    // Whole guide translated by the same delta; shape and W preserved.
    const delta = rootOf(out, 0).map((v, ax) => v - (actor.guides[ax] as number));
    for (let i = 0; i < actor.pointsPerGuide; i++) {
      const b = i * 4;
      for (let ax = 0; ax < 3; ax++) expect(out[b + ax]! - actor.guides[b + ax]!).toBeCloseTo(delta[ax]!, 7);
      expect(out[b + 3]).toBe(actor.guides[b + 3]);
    }
    expect(binding.apply(out, actor.guides)).toBe(false);
  });

  it("snaps a negatively offset root onto the bind surface at bind pose", () => {
    const actor = buildActor({ rootA: [0, -0.002236, 0.004472], rootB: [0, -0.003, 0] });
    const binding = makeBinding(actor);
    const out = new Float32Array(actor.guides);
    binding.apply(out, actor.guides);
    rootOf(out, 0).forEach((v, ax) => expect(v).toBeCloseTo(ANCHOR_A[ax]!, 6));
    rootOf(out, 1).forEach((v, ax) => expect(v).toBeCloseTo(ANCHOR_B[ax]!, 6));
  });

  it("places an offset root on the POSED anchor surface when the head moves", () => {
    const actor = buildActor({ rootA: [0, 0.001789, -0.003578] });
    const binding = makeBinding(actor);
    actor.head.quaternion.setFromAxisAngle(new Vector3(1, 0, 0), 0.35);
    const out = new Float32Array(actor.guides);
    binding.apply(out, actor.guides);
    const disp = expectedAnchorDisp(actor, [0, 1, 2], [1 / 3, 1 / 3, 1 / 3]);
    rootOf(out, 0).forEach((v, ax) => expect(v).toBeCloseTo(ANCHOR_A[ax]! + disp[ax]!, 5));
  });

  it("needs no correction for a root already on the raw bind surface", () => {
    const actor = buildActor();
    const binding = makeBinding(actor);
    const out = new Float32Array(actor.guides);
    binding.apply(out, actor.guides);
    rootOf(out, 0).forEach((v, ax) => expect(v).toBeCloseTo(ANCHOR_A[ax]!, 6));
    rootOf(out, 1).forEach((v, ax) => expect(v).toBeCloseTo(ANCHOR_B[ax]!, 6));
  });

  it("returns to the surface-attached pose (not rest) on pose A-B-A with offsets", () => {
    const actor = buildActor({ rootA: [0, 0.002236, -0.004472] });
    const binding = makeBinding(actor);
    const out = new Float32Array(actor.guides);
    const saved = actor.head.quaternion.clone();
    binding.apply(out, actor.guides);
    const first = new Float32Array(out);
    actor.head.quaternion.setFromAxisAngle(new Vector3(1, 0, 0), -0.3);
    binding.apply(out, actor.guides);
    actor.head.quaternion.copy(saved);
    expect(binding.apply(out, actor.guides)).toBe(true);
    for (let i = 0; i < out.length; i++) expect(Math.abs(out[i]! - first[i]!)).toBeLessThan(1e-6);
    // And that pose is the attached one, offset from the authored rest root.
    rootOf(out, 0).forEach((v, ax) => expect(v).toBeCloseTo(ANCHOR_A[ax]!, 6));
  });

  it("surface-attaches identically for a uniformly transformed and scaled actor", () => {
    const actor = buildActor({ rootA: [0, 0.001789, -0.003578] });
    const binding = makeBinding(actor);
    actor.root.position.set(1, 2, 3);
    actor.root.scale.setScalar(2.5);
    const out = new Float32Array(actor.guides);
    binding.apply(out, actor.guides);
    rootOf(out, 0).forEach((v, ax) => expect(v).toBeCloseTo(ANCHOR_A[ax]!, 6));
  });
});
