// One room/approach tier build: simplify geometry, downsample textures,
// prune unreachable resources and serialize a verified GLB, falling back
// to texture-only or source bytes when a rebuild gains nothing: no fewer
// triangles to draw and no smaller file.
// Split from the room builder script (which keeps profile normalization,
// the cloth-contact hold and publishing); code moved unchanged.
import assert from "node:assert/strict";
import { decodedView, glbFromBytes, pruneUnusedResources, serialize, verifyRepack } from "@station-humanoid-lod-lib/glb";
import { prepareGeometry } from "./geometry.mjs";
import { prepareTextures } from "./prepare-textures.mjs";

function indexValues(gltf, accessor) {
  const bytes = decodedView(gltf, accessor.bufferView);
  const offset = accessor.byteOffset ?? 0;
  const types = { 5121: [1, "getUint8"], 5123: [2, "getUint16"], 5125: [4, "getUint32"] };
  const [size, method] = types[accessor.componentType] ?? [];
  assert.ok(size && offset + accessor.count * size <= bytes.length, "Invalid index accessor storage");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return Array.from({ length: accessor.count }, (_, id) => view[method](offset + id * size, true));
}

export function triangleCount(gltf) {
  let sum = 0;
  for (const mesh of gltf.doc.meshes) for (const p of mesh.primitives) {
    const accessor = gltf.doc.accessors[p.indices ?? p.attributes.POSITION];
    const count = accessor?.count ?? 0;
    const mode = p.mode ?? 4;
    if (p.indices === undefined) {
      if (mode === 4) sum += count / 3;
      else if (mode === 5 || mode === 6) sum += Math.max(0, count - 2);
      continue;
    }
    const indices = indexValues(gltf, accessor);
    const triangle = (a,b,c) => Number(a !== b && a !== c && b !== c);
    if (mode === 4) for (let id = 0; id < indices.length; id += 3) {
      sum += triangle(indices[id], indices[id + 1], indices[id + 2]);
    }
    else if (mode === 5) for (let id = 2; id < indices.length; id++) {
      sum += triangle(indices[id - 2], indices[id - 1], indices[id]);
    }
    else if (mode === 6) for (let id = 2; id < indices.length; id++) {
      sum += triangle(indices[0], indices[id - 1], indices[id]);
    }
  }
  assert.ok(Number.isInteger(sum), "Triangle count must be integral");
  return sum;
}

function logicalGraph(doc) {
  const copy = structuredClone(doc);
  delete copy.bufferViews;
  delete copy.buffers;
  return copy;
}

function morphTotal(doc) {
  return doc.meshes.reduce((sum, mesh) => sum + mesh.primitives
    .reduce((inner, primitive) => inner + (primitive.targets?.length ?? 0), 0), 0);
}

export async function makeRoomTier(sourceBytes, source, profile, tier, held) {
  const doc = structuredClone(source.doc);
  const geometryViews = new Map();
  const textureViews = new Map();
  const { primitives, releasedMorphAccessors } = prepareGeometry(source, doc, geometryViews, profile, tier, held);
  const morphBefore = morphTotal(source.doc);
  const images = await prepareTextures(source, textureViews, tier);
  const replacements = new Map([...geometryViews, ...textureViews]);
  let pruned = pruneUnusedResources(source, doc, replacements);
  let bytes = serialize(source, doc, pruned.replacements, pruned.sourceViewIds);
  let selectedDoc = doc;
  const hasRequiredDrop = primitives.some(primitive => primitive.reason === "dropped-by-profile");
  let mode = geometryViews.size ? textureViews.size ? "geometry-and-textures" : "geometry-only"
    : textureViews.size ? "texture-only" : pruned.prunedBytes || pruned.prunedImages.length ? "pruned" : "source";
  // Fewer triangles is what a tier is for, so a simplified body stays even when its own vertex rows make the file a
  // little larger than the source.
  const keepAnyway = hasRequiredDrop
    || geometryViews.size > 0 && triangleCount(glbFromBytes(bytes)) < triangleCount(source);
  if (!keepAnyway && bytes.length >= sourceBytes.length && geometryViews.size && textureViews.size) {
    const textureDoc = structuredClone(source.doc);
    pruned = pruneUnusedResources(source, textureDoc, textureViews);
    bytes = serialize(source, textureDoc, pruned.replacements, pruned.sourceViewIds);
    selectedDoc = textureDoc;
    mode = "texture-only";
  }
  if (!keepAnyway && bytes.length >= sourceBytes.length) {
    bytes = sourceBytes;
    mode = "source";
  }
  const usesGeometry = mode === "geometry-and-textures" || mode === "geometry-only";
  const usesTextures = mode === "geometry-and-textures" || mode === "texture-only";
  const actualReplacements = bytes === sourceBytes ? new Map() : pruned.replacements;
  const built = bytes === sourceBytes ? source : glbFromBytes(bytes);
  if (built !== source) verifyRepack(source, built, actualReplacements, pruned.sourceViewIds);
  const actualGraph = logicalGraph(built.doc);
  const expectedGraph = bytes === sourceBytes ? logicalGraph(source.doc) : logicalGraph(selectedDoc);
  assert.deepEqual(actualGraph, expectedGraph, "The room build changed the actor's logical graph");
  return { bytes, mode, triangles: triangleCount(built), images, primitives,
    morphTargets: { before: morphBefore, after: bytes === sourceBytes ? morphBefore : morphTotal(selectedDoc) },
    releasedMorphAccessors,
    prunedImages: bytes === sourceBytes ? [] : pruned.prunedImages,
    prunedBytes: bytes === sourceBytes ? 0 : pruned.prunedBytes,
    applied: { geometryViews: usesGeometry ? geometryViews.size : 0, textureViews: usesTextures ? textureViews.size : 0 } };
}
