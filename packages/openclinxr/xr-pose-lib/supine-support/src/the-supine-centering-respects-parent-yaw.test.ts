import { Bone, BufferGeometry, Float32BufferAttribute, Group, MeshBasicMaterial, Skeleton, SkinnedMesh, Uint16BufferAttribute, Vector3 } from "three";
import { describe, expect, it } from "vitest";
import { centerSupineBodyOnDeck } from "@xr-pose-lib/supine-support";

/**
 * U7c — centerSupineBodyOnDeck computes its delta in WORLD XZ from the
 * bind-pose vertices' world positions, but applied it to the humanoid
 * root's LOCAL position. Under a yawed slot (the exam-table heading, or a
 * case-authored heading) the world delta lands rotated, leaving the body
 * centred beside the deck instead of on it (measured: bank primary-care
 * patient centre (0.68, 0.04) against its exam table centre (0.15, -0.9)).
 */
function bindRig(): SkinnedMesh {
  const bone = new Bone();
  bone.name = "pelvis";
  const positions: number[] = [];
  const normals: number[] = [];
  const skinIndices: number[] = [];
  const skinWeights: number[] = [];
  for (const y of [0, 0.9, 1.8]) {
    for (let index = 0; index < 4; index += 1) {
      positions.push(0, y, 0);
      normals.push(0, 0, 1);
      skinIndices.push(0, 0, 0, 0);
      skinWeights.push(1, 0, 0, 0);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
  geometry.setAttribute("normal", new Float32BufferAttribute(normals, 3));
  geometry.setAttribute("skinIndex", new Uint16BufferAttribute(skinIndices, 4));
  geometry.setAttribute("skinWeight", new Float32BufferAttribute(skinWeights, 4));
  const mesh = new SkinnedMesh(geometry, new MeshBasicMaterial());
  mesh.add(bone);
  mesh.bind(new Skeleton([bone]));
  return mesh;
}

function bindCentreWorld(mesh: SkinnedMesh): { x: number; z: number } {
  mesh.updateWorldMatrix(true, false);
  const e = mesh.matrixWorld.elements;
  const ys = [0, 0.9, 1.8];
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const y of ys) {
    const wx = e[0] * 0 + e[4] * y + e[8] * 0 + e[12];
    const wz = e[2] * 0 + e[6] * y + e[10] * 0 + e[14];
    minX = Math.min(minX, wx); maxX = Math.max(maxX, wx);
    minZ = Math.min(minZ, wz); maxZ = Math.max(maxZ, wz);
  }
  return { x: (minX + maxX) / 2, z: (minZ + maxZ) / 2 };
}

describe("supine centering under a yawed parent (U7c)", () => {
  it("lands the body centre on the deck centre when the slot yaw is -90 degrees", () => {
    const slot = new Group();
    slot.position.set(0.15, 0, -0.9);
    slot.rotation.y = -Math.PI / 2;
    const humanoidRoot = new Group();
    const mesh = bindRig();
    humanoidRoot.add(mesh);
    // The supine tip: bind +Y (body axis) mapped to local -X, as applySupinePose leaves it.
    humanoidRoot.rotation.z = Math.PI / 2;
    slot.add(humanoidRoot);
    slot.updateMatrixWorld(true);

    const before = bindCentreWorld(mesh);
    expect(before.x).toBeCloseTo(0.15, 5);
    expect(before.z).toBeCloseTo(-1.8, 5);

    centerSupineBodyOnDeck(humanoidRoot as never, { x: 0.15, z: -0.9 });

    const after = bindCentreWorld(mesh);
    expect(after.x).toBeCloseTo(0.15, 5);
    expect(after.z).toBeCloseTo(-0.9, 5);
    void Vector3;
  });

  it("is unchanged under an unyawed parent", () => {
    const slot = new Group();
    slot.position.set(-0.9, 0, -0.1);
    const humanoidRoot = new Group();
    const mesh = bindRig();
    humanoidRoot.add(mesh);
    humanoidRoot.rotation.z = Math.PI / 2;
    slot.add(humanoidRoot);
    slot.updateMatrixWorld(true);

    centerSupineBodyOnDeck(humanoidRoot as never, { x: -0.9, z: -0.1 });

    const after = bindCentreWorld(mesh);
    expect(after.x).toBeCloseTo(-0.9, 5);
    expect(after.z).toBeCloseTo(-0.1, 5);
  });
});
