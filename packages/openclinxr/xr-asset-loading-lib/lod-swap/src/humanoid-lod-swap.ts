import {
  type Material,
  Mesh,
  type Object3D,
  Texture,
  type BufferGeometry,
} from "three";
import { rebindHeadLockedTeeth } from "./rebind-head-locked-teeth.js";

export type HumanoidLodSwapResult = {
  swapped: string[];
  unmatchedLive: string[];
  unmatchedTier: string[];
};

// A tier root is cached and may feed more than one live actor. Once seen as an
// incoming resource it must not be disposed when one actor later leaves it.
const cachedTierGeometries = new WeakSet<BufferGeometry>();
const cachedTierTextures = new WeakSet<Texture>();

function meshesByName(root: Object3D): Map<string, Mesh> {
  const meshes = new Map<string, Mesh>();
  root.traverse((object) => {
    if (object instanceof Mesh && object.name.length > 0 && !meshes.has(object.name)) {
      meshes.set(object.name, object);
    }
  });
  return meshes;
}

function materialArray(material: Material | Material[]): Material[] {
  return Array.isArray(material) ? material : [material];
}

function release<T extends object & { dispose: () => void }>(
  counts: Map<T, number>,
  retained: WeakSet<T>,
  value: T,
): void {
  const remaining = (counts.get(value) ?? 1) - 1;
  counts.set(value, remaining);
  if (remaining === 0 && !retained.has(value)) value.dispose();
}

/** Every tier shares one UV layout, so a 4K skin fits them all; a tier's smaller copy must not replace it. */
const SKIN_HIGH_MAPS: ReadonlySet<string> = new Set(["map", "normalMap", "roughnessMap"]);

function copyTextureProperties(
  liveMaterial: Material,
  tierMaterial: Material,
  textureReferences: Map<Texture, number>,
): void {
  const liveRecord = liveMaterial as unknown as Record<string, unknown>;
  const tierRecord = tierMaterial as unknown as Record<string, unknown>;
  const keepsHighSkin = liveMaterial.userData["openClinXrSkinHigh"] === true;
  for (const key of Object.keys(tierRecord)) {
    if (keepsHighSkin && SKIN_HIGH_MAPS.has(key)) continue;
    const value = tierRecord[key];
    if (value instanceof Texture) {
      const replaced = liveRecord[key];
      liveRecord[key] = value;
      if (replaced instanceof Texture && replaced !== value) {
        release(textureReferences, cachedTierTextures, replaced);
      }
    }
  }
  liveMaterial.needsUpdate = true;
}

function copyMaterialTextures(liveMesh: Mesh, tierMesh: Mesh, textureReferences: Map<Texture, number>): void {
  const liveMaterials = materialArray(liveMesh.material);
  const tierMaterials = materialArray(tierMesh.material);
  for (let index = 0; index < liveMaterials.length; index += 1) {
    const liveMaterial = liveMaterials[index];
    const tierMaterial = tierMaterials[Math.min(index, tierMaterials.length - 1)];
    if (liveMaterial && tierMaterial) copyTextureProperties(liveMaterial, tierMaterial, textureReferences);
  }
}

function morphInfluencesByName(mesh: Mesh): Map<string, number> {
  const values = new Map<string, number>();
  const dictionary = mesh.morphTargetDictionary ?? {};
  const influences = mesh.morphTargetInfluences ?? [];
  for (const [name, index] of Object.entries(dictionary)) values.set(name, influences[index] ?? 0);
  return values;
}

function restoreMorphInfluences(mesh: Mesh, previous: ReadonlyMap<string, number>): void {
  mesh.updateMorphTargets();
  const dictionary = mesh.morphTargetDictionary ?? {};
  const influences = mesh.morphTargetInfluences;
  if (!influences) return;
  for (const [name, index] of Object.entries(dictionary)) influences[index] = previous.get(name) ?? 0;
}

/** Swap geometry and texture sources while retaining every live scene-graph object and material. */
export function swapHumanoidLodTier(liveRoot: Object3D, tierRoot: Object3D): HumanoidLodSwapResult {
  const liveMeshes = meshesByName(liveRoot);
  const tierMeshes = meshesByName(tierRoot);
  const swapped: string[] = [];
  const geometryReferences = new Map<BufferGeometry, number>();
  const textureReferences = new Map<Texture, number>();
  for (const mesh of tierMeshes.values()) {
    cachedTierGeometries.add(mesh.geometry);
    for (const material of materialArray(mesh.material)) {
      for (const value of Object.values(material)) {
        if (value instanceof Texture) cachedTierTextures.add(value);
      }
    }
  }
  for (const mesh of liveMeshes.values()) {
    geometryReferences.set(mesh.geometry, (geometryReferences.get(mesh.geometry) ?? 0) + 1);
    for (const material of materialArray(mesh.material)) {
      for (const value of Object.values(material)) {
        if (value instanceof Texture) textureReferences.set(value, (textureReferences.get(value) ?? 0) + 1);
      }
    }
  }

  for (const [name, liveMesh] of liveMeshes) {
    const tierMesh = tierMeshes.get(name);
    if (!tierMesh) continue;
    const previousMorphs = morphInfluencesByName(liveMesh);
    const replacedGeometry = liveMesh.geometry;
    liveMesh.geometry = tierMesh.geometry;
    restoreMorphInfluences(liveMesh, previousMorphs);
    copyMaterialTextures(liveMesh, tierMesh, textureReferences);
    if (replacedGeometry !== tierMesh.geometry) {
      release(geometryReferences, cachedTierGeometries, replacedGeometry);
    }
    swapped.push(name);
  }

  // This is the loader's only geometry-attribute mutator and must run on every incoming tier.
  rebindHeadLockedTeeth(liveRoot);

  return {
    swapped,
    unmatchedLive: [...liveMeshes.keys()].filter((name) => !tierMeshes.has(name)),
    unmatchedTier: [...tierMeshes.keys()].filter((name) => !liveMeshes.has(name)),
  };
}
