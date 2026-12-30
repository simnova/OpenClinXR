import { describe, expect, it, vi } from "vitest";
import {
  AnimationClip,
  AnimationMixer,
  Bone,
  BufferGeometry,
  Float32BufferAttribute,
  Group,
  MeshStandardMaterial,
  NumberKeyframeTrack,
  Skeleton,
  SkinnedMesh,
  Texture,
} from "three";
import { swapHumanoidLodTier } from "@xr-asset-loading-lib/lod-swap";

function geometry(morphNames: string[]): BufferGeometry {
  const result = new BufferGeometry();
  result.setAttribute("position", new Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3));
  result.setAttribute("skinIndex", new Float32BufferAttribute(new Array(12).fill(0), 4));
  result.setAttribute("skinWeight", new Float32BufferAttribute([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], 4));
  result.morphAttributes.position = morphNames.map((name, index) => {
    const attribute = new Float32BufferAttribute([0, 0, 0, index + 1, 0, 0, 0, 0, 0], 3);
    attribute.name = name;
    return attribute;
  });
  return result;
}

function skinned(name: string, geometryValue: BufferGeometry, skeleton: Skeleton, material: MeshStandardMaterial) {
  const mesh = new SkinnedMesh(geometryValue, material);
  mesh.name = name;
  mesh.add(skeleton.bones[0]!);
  mesh.bind(skeleton);
  mesh.updateMorphTargets();
  return mesh;
}

describe("swapHumanoidLodTier", () => {
  it("keeps the live root, skinned meshes, skeletons, materials, morph names, and mixer bindings", () => {
    const liveRoot = new Group();
    const tierRoot = new Group();
    const liveBone = new Bone();
    liveBone.name = "Spine";
    const liveSkeleton = new Skeleton([liveBone]);
    const liveTexture = new Texture({ id: "live" });
    const tierTexture = new Texture({ id: "tier" });
    const liveMaterial = new MeshStandardMaterial({ map: liveTexture });
    const liveBody = skinned("Body", geometry(["smile", "blink"]), liveSkeleton, liveMaterial);
    const liveTeeth = skinned("Teeth", geometry([]), liveSkeleton, new MeshStandardMaterial());
    liveRoot.add(liveBody, liveTeeth);
    liveBody.morphTargetInfluences![liveBody.morphTargetDictionary!["smile"]!] = 0.73;

    const tierBone = new Bone();
    tierBone.name = "Spine";
    const tierSkeleton = new Skeleton([tierBone]);
    const tierBodyGeometry = geometry(["blink", "smile"]);
    const tierBody = skinned("Body", tierBodyGeometry, tierSkeleton, new MeshStandardMaterial({ map: tierTexture }));
    const tierTeeth = skinned("Teeth", geometry([]), tierSkeleton, new MeshStandardMaterial());
    tierRoot.add(tierBody, tierTeeth);

    const rootIdentity = liveRoot;
    const meshIdentity = liveBody;
    const skeletonIdentity = liveBody.skeleton;
    const materialIdentity = liveBody.material;
    const mixer = new AnimationMixer(liveRoot);
    mixer.clipAction(new AnimationClip("spine", 1, [
      new NumberKeyframeTrack("Spine.position[x]", [0, 1], [0, 2]),
    ])).play();

    const result = swapHumanoidLodTier(liveRoot, tierRoot);
    mixer.update(0.5);

    expect(liveRoot).toBe(rootIdentity);
    expect(liveRoot.getObjectByName("Body")).toBe(meshIdentity);
    expect(liveBody.skeleton).toBe(skeletonIdentity);
    expect(liveBody.material).toBe(materialIdentity);
    expect(liveBody.geometry).toBe(tierBodyGeometry);
    expect((liveBody.material as MeshStandardMaterial).map?.image).toBe(tierTexture.image);
    expect(liveBody.morphTargetInfluences![liveBody.morphTargetDictionary!["smile"]!]).toBe(0.73);
    expect(liveBone.position.x).toBeCloseTo(1);
    expect(result).toEqual({ swapped: ["Body", "Teeth"], unmatchedLive: [], unmatchedTier: [] });
  });

  it("keeps a 4K skin through a detail-level change, and still swaps the tier's other maps", () => {
    const swapWith = (highSkin: boolean) => {
      const bone = new Bone();
      const live = new MeshStandardMaterial({ map: new Texture(), normalMap: new Texture(), roughnessMap: new Texture(), aoMap: new Texture() });
      if (highSkin) live.userData["openClinXrSkinHigh"] = true;
      const tier = new MeshStandardMaterial({ map: new Texture(), normalMap: new Texture(), roughnessMap: new Texture(), aoMap: new Texture() });
      const before = { map: live.map, normalMap: live.normalMap, roughnessMap: live.roughnessMap };
      const disposed = vi.fn();
      live.map!.addEventListener("dispose", disposed);
      swapHumanoidLodTier(
        new Group().add(skinned("Body", geometry([]), new Skeleton([bone]), live)),
        new Group().add(skinned("Body", geometry([]), new Skeleton([new Bone()]), tier)),
      );
      return { live, tier, before, disposed };
    };
    const high = swapWith(true);
    expect(high.live).toMatchObject(high.before);
    expect(high.disposed).not.toHaveBeenCalled();
    expect(high.live.aoMap).toBe(high.tier.aoMap);
    const plain = swapWith(false);
    expect(plain.live.map).toBe(plain.tier.map);
    expect(plain.disposed).toHaveBeenCalledOnce();
  });

  it("restores kept influences by name when the tier drops morph targets", () => {
    const liveRoot = new Group();
    const tierRoot = new Group();
    const liveBone = new Bone();
    liveBone.name = "Spine";
    const liveSkeleton = new Skeleton([liveBone]);
    const liveBody = skinned("Body", geometry(["smile", "blink", "frown"]), liveSkeleton, new MeshStandardMaterial());
    liveRoot.add(liveBody);
    liveBody.morphTargetInfluences![liveBody.morphTargetDictionary!["smile"]!] = 0.5;
    liveBody.morphTargetInfluences![liveBody.morphTargetDictionary!["blink"]!] = 0.25;
    liveBody.morphTargetInfluences![liveBody.morphTargetDictionary!["frown"]!] = 0.1;

    const tierBone = new Bone();
    tierBone.name = "Spine";
    const tierSkeleton = new Skeleton([tierBone]);
    const tierBody = skinned("Body", geometry(["blink"]), tierSkeleton, new MeshStandardMaterial());
    tierRoot.add(tierBody);

    const result = swapHumanoidLodTier(liveRoot, tierRoot);
    expect(result.swapped).toEqual(["Body"]);
    expect(Object.keys(liveBody.morphTargetDictionary!)).toEqual(["blink"]);
    expect(liveBody.morphTargetInfluences![liveBody.morphTargetDictionary!["blink"]!]).toBe(0.25);
  });

  it("reports meshes that cannot be matched by name", () => {
    const live = new Group();
    const tier = new Group();
    const liveOnly = new SkinnedMesh(geometry([]), new MeshStandardMaterial());
    liveOnly.name = "LiveOnly";
    const tierOnly = new SkinnedMesh(geometry([]), new MeshStandardMaterial());
    tierOnly.name = "TierOnly";
    live.add(liveOnly);
    tier.add(tierOnly);
    expect(swapHumanoidLodTier(live, tier)).toEqual({
      swapped: [], unmatchedLive: ["LiveOnly"], unmatchedTier: ["TierOnly"],
    });
  });

  it("does not dispose cached tier resources when another actor leaves that tier", () => {
    const tier = new Group();
    const cachedGeometry = geometry([]);
    const cachedTexture = new Texture({ id: "cached" });
    const tierMesh = new SkinnedMesh(cachedGeometry, new MeshStandardMaterial({ map: cachedTexture }));
    tierMesh.name = "Body";
    tier.add(tierMesh);

    const first = new Group();
    const firstMesh = new SkinnedMesh(geometry([]), new MeshStandardMaterial());
    firstMesh.name = "Body";
    first.add(firstMesh);
    swapHumanoidLodTier(first, tier);

    const nextTier = new Group();
    const nextMesh = new SkinnedMesh(geometry([]), new MeshStandardMaterial({ map: new Texture() }));
    nextMesh.name = "Body";
    nextTier.add(nextMesh);
    const geometryDispose = vi.spyOn(cachedGeometry, "dispose");
    const textureDispose = vi.spyOn(cachedTexture, "dispose");
    swapHumanoidLodTier(first, nextTier);

    expect(geometryDispose).not.toHaveBeenCalled();
    expect(textureDispose).not.toHaveBeenCalled();
  });
});
