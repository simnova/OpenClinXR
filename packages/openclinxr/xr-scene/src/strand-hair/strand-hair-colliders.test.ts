import {
  Bone,
  BufferGeometry,
  Float32BufferAttribute,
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
  resolveStrandHairCapsuleSegments,
  STRAND_HAIR_CAPSULE_STRIDE,
} from "./strand-hair-colliders.js";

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

describe("strand hair body capsule fitting", () => {
  it("recognizes MPFB neck, chest, shoulder and arm aliases", () => {
    const { bones } = riggedTube(0.1);
    const names = resolveStrandHairCapsuleSegments(bones).map((segment) => `${segment.start}->${segment.end}`);
    expect(names).toContain("spine03->spine05");
    expect(names).toContain("neck01->head");
    expect(names).toContain("clavicle.L->upperarm01.L");
    expect(names).toContain("upperarm01.R->lowerarm01.R");
  });

  it("derives radius from the skin surface rather than a fixed body constant", () => {
    const small = fitStrandHairBodyCapsules([riggedTube(0.08).mesh]).find((c) => c.names[0] === "spine03");
    const large = fitStrandHairBodyCapsules([riggedTube(0.16).mesh]).find((c) => c.names[0] === "spine03");
    expect(small).toBeDefined();
    expect(large).toBeDefined();
    expect((small as { radius: number }).radius).toBeGreaterThan(0.075);
    expect((large as { radius: number }).radius).toBeGreaterThan((small as { radius: number }).radius * 1.1);
  });

  it("serializes current bone endpoints into hair-local coordinates", () => {
    const { mesh, root } = riggedTube(0.1);
    const binding = fitStrandHairBodyCapsules([mesh]).find((c) => c.names[0] === "spine03");
    expect(binding).toBeDefined();
    const hair = new Object3D();
    hair.position.set(0.2, 0.3, 0.4);
    root.add(hair);
    root.updateMatrixWorld(true);
    const packed = createStrandHairCapsuleProvider([binding!], hair)();
    expect(packed).toHaveLength(STRAND_HAIR_CAPSULE_STRIDE);
    expect(packed[6]).toBeCloseTo(binding!.radius, 5);
    binding!.end.position.x += 0.05;
    root.updateMatrixWorld(true);
    const moved = createStrandHairCapsuleProvider([binding!], hair)();
    expect(moved[3]).not.toBeCloseTo(packed[3] as number, 5);
  });
});
