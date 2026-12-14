/**
 * rig-index: cached lookups equal the old uncached walks, and the cache goes stale on
 * add / remove / rename / skeleton replacement.
 */
import { resolvePoseBone } from "@openclinxr/asset-registry";
import { Bone, BufferGeometry, Float32BufferAttribute, Mesh, MeshBasicMaterial, Object3D, Skeleton, SkinnedMesh } from "three";
import { describe, expect, it } from "vitest";
import { findSupineBone } from "./hob-extremity-flex.js";
import { collectJointNames, findBonesBySanitisedName } from "./index.js";
import { rigIndex, withRigIndex } from "./rig-index.js";

function clean(name: string): string {
  return name.replaceAll(".", "");
}

function oldIsBone(object: Object3D): boolean {
  const candidate = object as Object3D & { isBone?: boolean; type?: string };
  return candidate.isBone === true || candidate.type === "Bone";
}

// Inline copies of the pre-index algorithms the cached versions must match.
function oldCollectJointNames(root: Object3D): Set<string> {
  const names = new Set<string>();
  root.traverse((object) => {
    if (object.name && oldIsBone(object)) names.add(clean(object.name));
  });
  root.traverse((object) => {
    const skinned = object as Object3D & { isSkinnedMesh?: boolean; skeleton?: { bones: Object3D[] } };
    if (!skinned.isSkinnedMesh || !skinned.skeleton?.bones) return;
    for (const bone of skinned.skeleton.bones) {
      if (bone.name) names.add(clean(bone.name));
    }
  });
  return names;
}

function oldFindBones(root: Object3D, target: string): Object3D[] {
  const found: Object3D[] = [];
  const consider = (object: Object3D): void => {
    if (object.name && clean(object.name) === target) found.push(object);
  };
  root.traverse(consider);
  root.traverse((object) => {
    const skinned = object as Object3D & { isSkinnedMesh?: boolean; skeleton?: { bones: Object3D[] } };
    if (!skinned.isSkinnedMesh || !skinned.skeleton?.bones) return;
    for (const bone of skinned.skeleton.bones) consider(bone);
  });
  return found;
}

function oldFindSupineBone(root: Object3D, ...names: string[]): Object3D | null {
  const want = new Set(names);
  const jointNames = oldCollectJointNames(root);
  for (const name of names) {
    const resolved = resolvePoseBone(clean(name), jointNames);
    if (resolved !== null) want.add(resolved);
  }
  let found: Object3D | null = null;
  const consider = (object: Object3D): void => {
    if (found) return;
    if (!want.has(object.name) && !want.has(clean(object.name))) return;
    if (!oldIsBone(object)) return;
    found = object;
  };
  root.traverse(consider);
  root.traverse((object) => {
    const skinned = object as Object3D & { isSkinnedMesh?: boolean; skeleton?: { bones: Object3D[] } };
    if (!skinned.isSkinnedMesh || !skinned.skeleton?.bones) return;
    for (const bone of skinned.skeleton.bones) consider(bone);
  });
  return found;
}

function namedBone(name: string): Bone {
  const bone = new Bone();
  bone.name = name;
  return bone;
}

/** Tree with dotted names, duplicates, and a skinned mesh whose bones live outside the root. */
function fixture(): { root: Object3D; mesh: SkinnedMesh; outside: Bone[] } {
  const root = new Object3D();
  root.name = "root";
  const pelvis = namedBone("pelvis");
  const thighDotted = namedBone("upper_leg.L");
  const thighPlain = namedBone("upper_legL");
  const dupA = namedBone("dup");
  const dupB = namedBone("dup");
  const group = new Object3D();
  group.name = "dup";
  pelvis.add(thighDotted);
  root.add(pelvis, thighPlain, dupA, group);
  group.add(dupB);
  const outside = [namedBone("spine.03"), namedBone("dup")];
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute([0, 0, 0, 1, 1, 1], 3));
  const mesh = new SkinnedMesh(geometry, new MeshBasicMaterial());
  mesh.name = "body";
  mesh.add(new Mesh(new BufferGeometry(), new MeshBasicMaterial()));
  root.add(mesh);
  mesh.skeleton = new Skeleton(outside);
  return { root, mesh, outside };
}

function expectRevalidates(root: Object3D): void {
  const before = rigIndex(root);
  root.add(new Object3D());
  expect(rigIndex(root)).not.toBe(before);
}

describe("rigIndex", () => {
  it("matches the old uncached results, order and duplicates included", () => {
    const { root } = fixture();
    const index = rigIndex(root);
    expect([...index.jointNames]).toEqual([...oldCollectJointNames(root)]);
    expect(index.jointNames).toEqual(oldCollectJointNames(root));
    for (const target of ["upper_legL", "dup", "spine03", "pelvis", "missing"]) {
      expect(findBonesBySanitisedName(root, target)).toEqual(oldFindBones(root, target));
    }
    // Untouched duplicate arrays stay aligned object-for-object, not just by name.
    expect(findBonesBySanitisedName(root, "dup").map((o) => o.name)).toEqual(["dup", "dup", "dup", "dup"]);
    expect(rigIndex(root)).toBe(index);
    for (const query of [["upper_legL"], ["spine03"], ["upper_legL", "spine03"], ["dup"], ["nope"]]) {
      expect(findSupineBone(root, ...query)).toBe(oldFindSupineBone(root, ...query));
    }
  });

  it("goes fresh after add, remove, rename and skeleton replacement", () => {
    const { root, mesh } = fixture();
    expect(collectJointNames(root).has("newBone")).toBe(false);
    const added = namedBone("newBone");
    root.add(added);
    expect(collectJointNames(root).has("newBone")).toBe(true);
    expect(findBonesBySanitisedName(root, "newBone")).toHaveLength(1);

    root.remove(added);
    expect(collectJointNames(root).has("newBone")).toBe(false);
    expect(findBonesBySanitisedName(root, "newBone")).toHaveLength(0);

    added.name = "renamed.Bone";
    root.add(added);
    // Dotted rename sanitises to the same key the lookup uses.
    expect(findBonesBySanitisedName(root, "renamedBone")).toEqual([added]);

    const before = findSupineBone(root, "spine03");
    expect(before).not.toBeNull();
    mesh.skeleton = new Skeleton([namedBone("otherSpine")]);
    expect(findSupineBone(root, "spine03")).toBeNull();
    expect(collectJointNames(root).has("spine03")).toBe(false);
    expect(collectJointNames(root).has("otherSpine")).toBe(true);

    const twin = namedBone("twin.01");
    mesh.skeleton.bones.push(twin);
    expect(collectJointNames(root).has("twin01")).toBe(true);
    expect(findBonesBySanitisedName(root, "twin01")).toEqual([twin]);
  });

  it("sees renames of skeleton bones living outside the root", () => {
    const { root, outside } = fixture();
    expect(findBonesBySanitisedName(root, "spine03")).toHaveLength(1);
    outside[0]!.name = "spine.04";
    expect(findBonesBySanitisedName(root, "spine03")).toHaveLength(0);
    expect(findBonesBySanitisedName(root, "spine04").length).toBe(1);
    expect(findSupineBone(root, "spine03")).toBeNull();
  });

  it("nested pins share one entry and other roots stay independent", () => {
    const { root } = fixture();
    const other = new Object3D();
    other.name = "other-root";
    const outer = withRigIndex(root, () => {
      const a = rigIndex(root);
      const otherIndex = rigIndex(other);
      expect(otherIndex.root).toBe(other);
      const inner = withRigIndex(root, () => rigIndex(root));
      expect(inner).toBe(a);
      expect(rigIndex(other)).toBe(otherIndex);
      return a;
    });
    expect(rigIndex(root)).toBe(outer);
    expectRevalidates(root);
  });

  it("releases the pin after a throw", () => {
    const { root } = fixture();
    const before = rigIndex(root);
    expect(() => withRigIndex(root, () => {
      expect(rigIndex(root)).toBe(before);
      throw new Error("boom");
    })).toThrow("boom");
    expectRevalidates(root);
  });

  it("sees a mutation made after the pin", () => {
    const { root } = fixture();
    const before = withRigIndex(root, () => rigIndex(root));
    expectRevalidates(root);
    const added = namedBone("afterPinBone");
    root.add(added);
    expect(collectJointNames(root).has("afterPinBone")).toBe(true);
    expect(rigIndex(root)).not.toBe(before);
    root.remove(added);
  });
});
