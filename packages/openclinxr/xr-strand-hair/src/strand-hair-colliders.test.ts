import {
  Bone,
  BufferGeometry,
  Float32BufferAttribute,
  Matrix4,
  MeshBasicMaterial,
  Object3D,
  Skeleton,
  SkinnedMesh,
  Uint16BufferAttribute,
} from "three";
import { describe, expect, it } from "vitest";
import {
  createStrandHairCapsuleProvider,
  fitStrandHairBodyCapsules,
  STRAND_HAIR_CAPSULE_STRIDE,
} from "@openclinxr/xr-strand-hair";

/** Binding shape derived from the published fit (the binding type itself
 * stays unpublished: no outside production consumer names it). */
type StrandHairCapsuleBinding = ReturnType<typeof fitStrandHairBodyCapsules>[number];

function riggedTube(radius: number): { mesh: SkinnedMesh; root: Object3D; bones: Bone[] } {
  const names = [
    "spine01", "spine02", "spine03", "spine04", "spine05", "neck01", "neck02", "neck03", "head",
    "clavicle.L", "upperarm01.L", "lowerarm01.L", "clavicle.R", "upperarm01.R", "lowerarm01.R",
  ];
  const bones = names.map((name) => Object.assign(new Bone(), { name }));
  const byName = new Map(bones.map((bone) => [bone.name, bone]));
  for (let i = 1; i <= 8; i++) (bones[i - 1] as Bone).add(bones[i] as Bone);
  (byName.get("spine05") as Bone).add(byName.get("clavicle.L") as Bone, byName.get("clavicle.R") as Bone);
  (byName.get("clavicle.L") as Bone).add(byName.get("upperarm01.L") as Bone);
  (byName.get("upperarm01.L") as Bone).add(byName.get("lowerarm01.L") as Bone);
  (byName.get("clavicle.R") as Bone).add(byName.get("upperarm01.R") as Bone);
  (byName.get("upperarm01.R") as Bone).add(byName.get("lowerarm01.R") as Bone);
  for (let i = 1; i <= 8; i++) (bones[i] as Bone).position.y = 0.1;
  byName.get("clavicle.L")!.position.set(0.03, 0.02, 0);
  byName.get("upperarm01.L")!.position.set(0.12, 0, 0);
  byName.get("lowerarm01.L")!.position.set(0.16, 0, 0);
  byName.get("clavicle.R")!.position.set(-0.03, 0.02, 0);
  byName.get("upperarm01.R")!.position.set(-0.12, 0, 0);
  byName.get("lowerarm01.R")!.position.set(-0.16, 0, 0);
  const vertices: number[] = [];
  const skinIndex: number[] = [];
  const skinWeight: number[] = [];
  const spine03Index = names.indexOf("spine03");
  for (let ring = 0; ring < 3; ring++) {
    for (let i = 0; i < 16; i++) {
      const az = i / 16 * Math.PI * 2;
      vertices.push(Math.cos(az) * radius, ring * 0.1, Math.sin(az) * radius);
      skinIndex.push(spine03Index, 0, 0, 0);
      skinWeight.push(1, 0, 0, 0);
    }
  }
  // Skin-weighted vertices on the neck/clavicle/arm bones so the published
  // fit emits those segments (segment resolution is internal; the fit's
  // binding names are its public trace).
  for (const boneName of ["neck01", "clavicle.L", "upperarm01.L", "lowerarm01.L", "clavicle.R", "upperarm01.R", "lowerarm01.R"]) {
    const boneIndex = names.indexOf(boneName);
    for (let k = 0; k < 6; k++) {
      vertices.push(0.04 + 0.01 * k, 0.03 * k, 0.02 * k);
      skinIndex.push(boneIndex, 0, 0, 0);
      skinWeight.push(1, 0, 0, 0);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(vertices, 3));
  geometry.setAttribute("skinIndex", new Uint16BufferAttribute(skinIndex, 4));
  geometry.setAttribute("skinWeight", new Float32BufferAttribute(skinWeight, 4));
  const mesh = new SkinnedMesh(geometry, new MeshBasicMaterial());
  mesh.add(bones[0] as Bone);
  mesh.bind(new Skeleton(bones));
  const root = new Object3D();
  root.add(mesh);
  root.updateMatrixWorld(true);
  return { mesh, root, bones };
}

/**
 * Upper-back fixture in bind space. Spine levels sit at y=0..0.4 in both
 * numbering directions; only the hierarchy order (and hence which spine is
 * the neck's nearest spine ancestor) differs. Anchor-weighted vertices form
 * back (z=-posterior) and front (z=+0.09) sheets spanning x=-0.13..0.13 and
 * y=0.38..0.542 around the anchor at (0, 0.4, 0).
 */
function upperBackRig(opts: {
  descending: boolean;
  posterior: number;
  decoys?: boolean;
}): { mesh: SkinnedMesh; root: Object3D; bones: Bone[]; anchorName: string } {
  const spineOrder = opts.descending
    ? ["spine05", "spine04", "spine03", "spine02", "spine01"]
    : ["spine01", "spine02", "spine03", "spine04", "spine05"];
  const anchorName = opts.descending ? "spine01" : "spine05";
  const bone = (name: string, x = 0, y = 0, z = 0): Bone => {
    const b = Object.assign(new Bone(), { name });
    b.position.set(x, y, z);
    return b;
  };
  const rootBone = bone("root", 0, -0.1, 0);
  const spines = spineOrder.map((name, i) => bone(name, 0, i * 0.1, 0));
  const anchor = spines[spines.length - 1] as Bone;
  const neck01 = bone("neck01", 0, 0.1, 0);
  const neck02 = bone("neck02", 0, 0.08, 0);
  const neck03 = bone("neck03", 0, 0.08, 0);
  const head = bone("head", 0, 0.08, 0);
  const clavL = bone("clavicle.L", 0.04, 0.05, 0.02);
  const upperL = bone("upperarm01.L", 0.12, 0, 0);
  const lowerL = bone("lowerarm01.L", 0.16, 0, 0);
  const clavR = bone("clavicle.R", -0.04, 0.05, 0.02);
  const upperR = bone("upperarm01.R", -0.12, 0, 0);
  const lowerR = bone("lowerarm01.R", -0.16, 0, 0);
  rootBone.add(spines[0] as Bone);
  for (let i = 1; i < spines.length; i++) (spines[i - 1] as Bone).add(spines[i] as Bone);
  anchor.add(neck01, clavL, clavR);
  neck01.add(neck02); neck02.add(neck03); neck03.add(head);
  clavL.add(upperL); upperL.add(lowerL);
  clavR.add(upperR); upperR.add(lowerR);
  const bones: Bone[] = [rootBone, ...spines, neck01, neck02, neck03, head, clavL, upperL, lowerL, clavR, upperR, lowerR];
  const indexOf = (name: string): number => bones.findIndex((b) => b.name === name);
  const vertices: number[] = [];
  const skinIndex: number[] = [];
  const skinWeight: number[] = [];
  const push = (x: number, y: number, z: number, boneName: string): void => {
    vertices.push(x, y, z);
    skinIndex.push(indexOf(boneName), 0, 0, 0);
    skinWeight.push(1, 0, 0, 0);
  };
  for (let level = 0; level < 10; level++) {
    const y = 0.38 + level * 0.018;
    for (let step = 0; step < 14; step++) {
      const x = -0.13 + step * 0.02;
      push(x, y, -opts.posterior, anchorName);
      // Front sheet sits higher than the back sheet, so the whole-cloud
      // median height differs from the posterior-surface median height.
      push(x, y + 0.1, 0.09, anchorName);
    }
  }
  if (opts.decoys) {
    // Vertices that must never enter the upper-back fit: the next spine down
    // the chain and the root/pelvis, at extreme posterior/span values.
    const decoyBone = opts.descending ? "spine02" : "spine04";
    for (let i = 0; i < 20; i++) {
      push(-0.5 + i * 0.05, 0.3, -0.5, decoyBone);
      push(-0.5 + i * 0.05, -0.1, -0.5, "root");
    }
  }
  for (let ring = 0; ring < 3; ring++) {
    for (let i = 0; i < 8; i++) {
      const az = i / 8 * Math.PI * 2;
      push(Math.cos(az) * 0.03, 0.52 + ring * 0.06, Math.sin(az) * 0.03, "neck02");
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(vertices, 3));
  geometry.setAttribute("skinIndex", new Uint16BufferAttribute(skinIndex, 4));
  geometry.setAttribute("skinWeight", new Float32BufferAttribute(skinWeight, 4));
  const mesh = new SkinnedMesh(geometry, new MeshBasicMaterial());
  mesh.add(rootBone);
  mesh.bind(new Skeleton(bones));
  const root = new Object3D();
  root.add(mesh);
  root.updateMatrixWorld(true);
  return { mesh, root, bones, anchorName };
}

const transverseOf = (bindings: StrandHairCapsuleBinding[]): StrandHairCapsuleBinding =>
  bindings.find((b) => b.anchor !== undefined) as StrandHairCapsuleBinding;

describe("strand hair body capsule fitting", () => {
  it("recognizes MPFB neck, shoulder and arm aliases without a spine-numbered chest segment", () => {
    const { mesh } = riggedTube(0.1);
    const names = fitStrandHairBodyCapsules([mesh]).map((binding) => `${binding.names[0]}->${binding.names[1]}`);
    expect(names).not.toContain("spine03->spine05");
    expect(names).toContain("neck01->head");
    expect(names).toContain("clavicle.L->upperarm01.L");
    expect(names).toContain("upperarm01.R->lowerarm01.R");
  });

  it.each([false, true])(
    "anchors the transverse upper-back capsule at the neck's nearest spine ancestor (descending=%s)",
    (descending) => {
      const { mesh, anchorName } = upperBackRig({ descending, posterior: 0.07 });
      const bindings = fitStrandHairBodyCapsules([mesh]);
      const transverse = transverseOf(bindings);
      expect(transverse).toBeDefined();
      expect(transverse.anchor?.name).toBe(anchorName);
      // Cross-section fit: (posterior 0.07 + anterior 0.09) / 2.
      expect(transverse.radius).toBeCloseTo(0.08, 2);
      expect(bindings.length).toBeLessThanOrEqual(6);
      expect(bindings.some((b) => b.names[0] === "neck01" && b.names[1] === "head")).toBe(true);
    },
  );

  it("excludes pelvis/root-weighted vertices from the descending-chain fit", () => {
    const { mesh } = upperBackRig({ descending: true, posterior: 0.07, decoys: true });
    const transverse = transverseOf(fitStrandHairBodyCapsules([mesh]));
    expect(transverse.anchor?.name).toBe("spine01");
    // Any spine02/root leakage would pull the posterior depth toward 0.5 m.
    expect(transverse.radius).toBeLessThan(0.085);
    expect(transverse.radius).toBeCloseTo(0.08, 2);
  });

  it("derives posterior depth from the skin surface rather than a fixed body constant", () => {
    const small = transverseOf(fitStrandHairBodyCapsules([upperBackRig({ descending: true, posterior: 0.05 }).mesh]));
    const large = transverseOf(fitStrandHairBodyCapsules([upperBackRig({ descending: true, posterior: 0.09 }).mesh]));
    // Radius is half the posterior+anterior extent sum (anterior fixed 0.09).
    expect(small.radius).toBeCloseTo(0.07, 2);
    expect(large.radius).toBeCloseTo(0.09, 2);
    expect(large.radius).toBeGreaterThan(small.radius);
  });

  it("fits a transverse span at the median height of the posterior-surface subset", () => {
    const { mesh, root } = upperBackRig({ descending: false, posterior: 0.07 });
    const transverse = transverseOf(fitStrandHairBodyCapsules([mesh]));
    const hair = new Object3D();
    root.add(hair);
    root.updateMatrixWorld(true);
    const packed = createStrandHairCapsuleProvider([transverse], hair)();
    // Endpoints share one height at the posterior-surface median (y=0.452;
    // the front sheet is higher, so the whole-cloud median would be ~0.50),
    // sit on the
    // spine axis in depth (z=0), and span the shoulder width (x=+-0.13).
    expect(Math.abs((packed[0] as number) - (packed[3] as number))).toBeGreaterThan(0.22);
    expect(packed[1]).toBeCloseTo(0.452, 2);
    expect(packed[4]).toBeCloseTo(0.452, 2);
    expect(packed[2]).toBeCloseTo(0.01, 2);
    expect(packed[5]).toBeCloseTo(0.01, 2);
  });

  it("moves the transverse capsule with a 20 degree upper-torso rotation", () => {
    const { mesh, root, bones, anchorName } = upperBackRig({ descending: true, posterior: 0.07 });
    const transverse = transverseOf(fitStrandHairBodyCapsules([mesh]));
    const hair = new Object3D();
    root.add(hair);
    root.updateMatrixWorld(true);
    const provider = createStrandHairCapsuleProvider([transverse], hair);
    const before = provider().slice();
    expect(before).toHaveLength(STRAND_HAIR_CAPSULE_STRIDE);
    const anchor = bones.find((b) => b.name === anchorName) as Bone;
    anchor.rotation.y = (20 * Math.PI) / 180;
    root.updateMatrixWorld(true);
    const after = provider();
    const spanBefore = Math.hypot((before[3] as number) - (before[0] as number), (before[5] as number) - (before[2] as number));
    const spanAfter = Math.hypot((after[3] as number) - (after[0] as number), (after[5] as number) - (after[2] as number));
    expect(spanAfter).toBeCloseTo(spanBefore, 5);
    // Endpoints were on the x axis about the anchor; a yaw must move them off it.
    expect(after[2]).not.toBeCloseTo(0.01, 2);
    expect(Math.abs(after[5] as number)).toBeGreaterThan(0.03);
    expect(after[2]).not.toBeCloseTo(before[2] as number, 3);
  });

  it("gracefully omits the transverse fit when no upper-torso skin is weighted to the anchor", () => {
    const { mesh } = riggedTube(0.1);
    const bindings = fitStrandHairBodyCapsules([mesh]);
    expect(bindings.some((b) => b.anchor !== undefined)).toBe(false);
    expect(bindings.some((b) => b.names[0] === "spine03")).toBe(false);
  });

  it("fits capsule radii in hair-local units independent of actor scale at fit time (H9)", () => {
    // Recorded H9 fan: the fit ran while the actor root was still at native
    // scale (~12x placed scale), so world-unit radii were later divided by
    // the placed hair scale (~1) and teleported hair ~1 m off the scalp.
    const { mesh, root } = upperBackRig({ descending: true, posterior: 0.07 });
    root.scale.setScalar(12);
    root.updateMatrixWorld(true);
    const bindings = fitStrandHairBodyCapsules([mesh]);
    expect(bindings.length).toBeGreaterThan(0);
    root.scale.setScalar(1);
    root.updateMatrixWorld(true);
    const hair = new Object3D();
    root.add(hair);
    root.updateMatrixWorld(true);
    const packed = createStrandHairCapsuleProvider(bindings, hair)();
    const radii = bindings.map((_, i) => packed[i * STRAND_HAIR_CAPSULE_STRIDE + 6] as number);
    // Same actor-local radii as a scale-1 fit (transverse 0.08, neck ring 0.03).
    for (const radius of radii) expect(radius).toBeLessThan(0.15);
    expect(transverseOf(bindings).radius).toBeCloseTo(0.08, 2);
  });

  it("fits capsule radii through the groom-to-bone scale when placement scaling is pending (H9)", () => {
    const { mesh, root } = upperBackRig({ descending: true, posterior: 0.07 });
    root.scale.setScalar(12);
    root.updateMatrixWorld(true);
    const groomToBone = new Matrix4().makeScale(0.5, 0.5, 0.5);
    const bindings = fitStrandHairBodyCapsules([mesh], groomToBone);
    expect(bindings.length).toBeGreaterThan(0);
    root.scale.setScalar(1);
    root.updateMatrixWorld(true);
    const hair = new Object3D();
    hair.matrixAutoUpdate = false;
    hair.matrix.copy(groomToBone);
    root.add(hair);
    root.updateMatrixWorld(true);
    const packed = createStrandHairCapsuleProvider(bindings, hair)();
    const radii = bindings.map((_, i) => packed[i * STRAND_HAIR_CAPSULE_STRIDE + 6] as number);
    // Hair-world scale at fit is 12*0.5=6, so hair-local radii double the
    // scale-1 fit values (transverse 0.08 -> 0.16) instead of scaling ~12x.
    expect(transverseOf(bindings).radius).toBeCloseTo(0.16, 2);
    for (const radius of radii) expect(radius).toBeLessThan(0.3);
  });

  it("fits from current bone matrices even when placement scaling left them stale (H9)", () => {
    // Skeleton.update() reads bone.matrixWorld as-is; if placement changed
    // the actor root after the bones were last updated, a fit that does not
    // force-update bones mixes stale skinned points with current endpoints.
    const { mesh, root } = upperBackRig({ descending: true, posterior: 0.07 });
    root.scale.setScalar(12);
    root.updateMatrixWorld(true);
    mesh.skeleton.update();
    // Placement scale lands on the root only; bone matrices stay at 12x.
    root.scale.setScalar(1);
    const bindings = fitStrandHairBodyCapsules([mesh]);
    expect(bindings.length).toBeGreaterThan(0);
    root.updateMatrixWorld(true);
    const hair = new Object3D();
    root.add(hair);
    root.updateMatrixWorld(true);
    const packed = createStrandHairCapsuleProvider(bindings, hair)();
    const radii = bindings.map((_, i) => packed[i * STRAND_HAIR_CAPSULE_STRIDE + 6] as number);
    for (const radius of radii) expect(radius).toBeLessThan(0.15);
    expect(transverseOf(bindings).radius).toBeCloseTo(0.08, 2);
  });

  it("serializes current bone endpoints into hair-local coordinates", () => {
    const { root, bones } = riggedTube(0.1);
    const byName = new Map(bones.map((bone) => [bone.name, bone as Bone]));
    const binding: StrandHairCapsuleBinding = {
      start: byName.get("spine03") as Bone,
      end: byName.get("spine05") as Bone,
      radius: 0.08,
      names: ["spine03", "spine05"],
    };
    const hair = new Object3D();
    hair.position.set(0.2, 0.3, 0.4);
    root.add(hair);
    root.updateMatrixWorld(true);
    const packed = createStrandHairCapsuleProvider([binding], hair)();
    expect(packed).toHaveLength(STRAND_HAIR_CAPSULE_STRIDE);
    expect(packed[6]).toBeCloseTo(binding.radius, 5);
    binding.end.position.x += 0.05;
    root.updateMatrixWorld(true);
    const moved = createStrandHairCapsuleProvider([binding], hair)();
    expect(moved[3]).not.toBeCloseTo(packed[3] as number, 5);
  });
});
