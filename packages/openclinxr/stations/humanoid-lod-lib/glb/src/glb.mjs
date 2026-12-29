import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from "meshoptimizer";

export const MESHOPT = "EXT_meshopt_compression";
const localRequire = createRequire(import.meta.url);
const dependencyRequire = process.env.OPENCLINXR_STUDY_DEPENDENCIES
  ? createRequire(resolve(process.env.OPENCLINXR_STUDY_DEPENDENCIES, "humanoid-room.cjs"))
  : localRequire;
export { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier };
export function loadSharp() {
  try {
    return localRequire("sharp");
  } catch (error) {
    if (error.code !== "MODULE_NOT_FOUND" || !process.env.OPENCLINXR_STUDY_DEPENDENCIES) throw error;
    return createRequire(dependencyRequire.resolve("@gltf-transform/cli"))("sharp");
  }
}
await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready, MeshoptSimplifier.ready]);

const supportedExtensions = new Set([
  MESHOPT, "KHR_draco_mesh_compression", "KHR_lights_punctual", "KHR_mesh_quantization",
  "KHR_texture_transform", "KHR_texture_basisu", "KHR_materials_anisotropy", "KHR_materials_clearcoat",
  "KHR_materials_diffuse_transmission", "KHR_materials_dispersion", "KHR_materials_emissive_strength",
  "KHR_materials_ior", "KHR_materials_iridescence", "KHR_materials_pbrSpecularGlossiness",
  "KHR_materials_sheen", "KHR_materials_specular", "KHR_materials_transmission",
  "KHR_materials_unlit", "KHR_materials_variants", "KHR_materials_volume",
  "KHR_animation_pointer", "EXT_texture_avif", "EXT_texture_webp", "EXT_mesh_gpu_instancing",
  "OPENCLINXR_skin_shade",
]);
export const align = value => Math.ceil(value / 4) * 4;
export const arrayBytes = value => Buffer.from(value.buffer, value.byteOffset, value.byteLength);

export function glbFromBytes(bytes) {
  assert.ok(bytes.length >= 28 && bytes.toString("ascii", 0, 4) === "glTF", "Expected a GLB");
  assert.equal(bytes.readUInt32LE(4), 2, "Expected GLB version 2");
  assert.equal(bytes.readUInt32LE(8), bytes.length, "Invalid GLB total length");
  const jsonEnd = 20 + bytes.readUInt32LE(12);
  assert.ok(jsonEnd + 8 <= bytes.length && jsonEnd % 4 === 0, "Invalid GLB JSON length");
  assert.equal(bytes.toString("ascii", 16, 20), "JSON", "Missing GLB JSON chunk");
  assert.equal(bytes.toString("ascii", jsonEnd + 4, jsonEnd + 8), "BIN\0", "Missing GLB BIN chunk");
  assert.equal(jsonEnd + 8 + bytes.readUInt32LE(jsonEnd), bytes.length, "Invalid GLB BIN length");
  const doc = JSON.parse(bytes.subarray(20, jsonEnd));
  const bin = bytes.subarray(jsonEnd + 8);
  assert.equal(doc.asset?.version, "2.0");
  assert.ok(Array.isArray(doc.meshes) && doc.meshes.length && Array.isArray(doc.accessors), "GLB requires meshes and accessors");
  assert.ok(doc.skins?.length && doc.nodes?.some(node => Number.isInteger(node.skin) && Number.isInteger(node.mesh)),
    "GLB requires a skinned mesh node");
  assert.ok(Array.isArray(doc.bufferViews) && Array.isArray(doc.buffers) && doc.buffers.length <= 2,
    "GLB requires embedded buffers");
  assert.ok(!doc.buffers[0].uri && align(doc.buffers[0].byteLength) === bin.length, "Invalid embedded buffer length");
  if (doc.buffers[1]) {
    assert.ok(!doc.buffers[1].uri && doc.buffers[1].extensions?.[MESHOPT]?.fallback === true,
      "Only Meshopt virtual fallback may use a second buffer");
  }
  for (const name of new Set([...(doc.extensionsUsed ?? []), ...(doc.extensionsRequired ?? [])])) {
    assert.ok(supportedExtensions.has(name), "Unsupported GLB extension for safe repacking: " + name);
  }
  for (const image of doc.images ?? []) {
    assert.ok(Number.isInteger(image.bufferView) || image.uri?.startsWith("data:"),
      "The source must embed images");
  }
  for (const [index, view] of doc.bufferViews.entries()) {
    checkedView(doc, view, "bufferView " + index);
    const meshopt = view.extensions?.[MESHOPT];
    if (meshopt) {
      checkedView(doc, meshopt, "meshopt bufferView " + index);
      assert.equal(meshopt.buffer, 0, "Meshopt payload must reside in embedded BIN");
      assert.equal(view.byteLength, meshopt.byteStride * meshopt.count, "Invalid Meshopt decoded length");
    } else {
      assert.equal(view.buffer, 0, "Virtual fallback view requires a Meshopt payload");
    }
  }
  validateReferences(doc);
  return { doc, bin, decoded: new Map() };
}

function validateReferences(doc) {
  function reference(items, id, label) {
    assert.ok(Number.isInteger(id) && items?.[id], "Invalid " + label + " reference");
    return items[id];
  }
  for (const [id, accessor] of doc.accessors.entries()) {
    assert.ok(Number.isInteger(accessor.count) && accessor.count > 0, "Invalid accessor count " + id);
    if (accessor.bufferView !== undefined) reference(doc.bufferViews, accessor.bufferView, "accessor buffer view");
    if (accessor.sparse) {
      reference(doc.bufferViews, accessor.sparse.indices?.bufferView, "sparse index view");
      reference(doc.bufferViews, accessor.sparse.values?.bufferView, "sparse value view");
    }
  }
  for (const mesh of doc.meshes) {
    assert.ok(Array.isArray(mesh.primitives) && mesh.primitives.length, "Mesh is missing primitives");
    for (const primitive of mesh.primitives) {
      reference(doc.accessors, primitive.attributes?.POSITION, "position accessor");
      for (const id of Object.values(primitive.attributes)) reference(doc.accessors, id, "mesh attribute");
      if (primitive.indices !== undefined) reference(doc.accessors, primitive.indices, "mesh index accessor");
      if (primitive.material !== undefined) reference(doc.materials, primitive.material, "material");
      for (const target of primitive.targets ?? []) {
        for (const id of Object.values(target)) reference(doc.accessors, id, "morph target accessor");
      }
    }
  }
  for (const node of doc.nodes) {
    if (node.mesh !== undefined) reference(doc.meshes, node.mesh, "node mesh");
    if (node.skin !== undefined) reference(doc.skins, node.skin, "node skin");
    for (const id of node.children ?? []) reference(doc.nodes, id, "child node");
  }
  for (const skin of doc.skins) {
    assert.ok(Array.isArray(skin.joints) && skin.joints.length, "Skin is missing joints");
    for (const id of skin.joints) reference(doc.nodes, id, "joint node");
    if (skin.inverseBindMatrices !== undefined) {
      const bind = reference(doc.accessors, skin.inverseBindMatrices, "inverse bind accessor");
      assert.ok(bind.type === "MAT4" && bind.count >= skin.joints.length, "Invalid inverse bind rows");
    }
  }
  for (const animation of doc.animations ?? []) {
    for (const item of animation.samplers) {
      reference(doc.accessors, item.input, "animation time accessor");
      reference(doc.accessors, item.output, "animation value accessor");
    }
    for (const item of animation.channels) {
      reference(animation.samplers, item.sampler, "animation sampler");
      if (item.target.node !== undefined) reference(doc.nodes, item.target.node, "animation target node");
    }
  }
  for (const image of doc.images ?? []) {
    if (image.bufferView !== undefined) reference(doc.bufferViews, image.bufferView, "embedded image");
  }
}

function checkedView(doc, view, label) {
  const offset = view.byteOffset ?? 0;
  const length = view.byteLength;
  assert.ok(doc.buffers[view.buffer] && Number.isInteger(offset) && offset >= 0
    && Number.isInteger(length) && length > 0 && offset + length <= doc.buffers[view.buffer].byteLength,
  "Invalid " + label);
}

function slice(bin, view) {
  const offset = view.byteOffset ?? 0;
  return bin.subarray(offset, offset + view.byteLength);
}

export function decodedView(gltf, id) {
  if (gltf.decoded.has(id)) return gltf.decoded.get(id);
  const view = gltf.doc.bufferViews[id];
  assert.ok(view, "Missing bufferView");
  const meshopt = view.extensions?.[MESHOPT];
  if (!meshopt) return slice(gltf.bin, view);
  const decoded = Buffer.alloc(view.byteLength);
  MeshoptDecoder.decodeGltfBuffer(decoded, meshopt.count, meshopt.byteStride, slice(gltf.bin, meshopt),
    meshopt.mode, meshopt.filter);
  gltf.decoded.set(id, decoded);
  return decoded;
}

export function pruneUnusedResources(gltf, doc, replacements) {
  const textureReferences = [];
  function findTextureReferences(value) {
    if (!value || typeof value !== "object") return;
    for (const [key, item] of Object.entries(value)) {
      if (key === "index" && Number.isInteger(item) && doc.textures?.[item]) {
        textureReferences.push({ parent: value, key, id: item });
      } else findTextureReferences(item);
    }
  }
  for (const material of doc.materials ?? []) findTextureReferences(material);
  const textureIds = [...new Set(textureReferences.map(reference => reference.id))].sort((a,b) => a-b);
  const textureMap = new Map(textureIds.map((id, index) => [id, index]));
  for (const reference of textureReferences) reference.parent[reference.key] = textureMap.get(reference.id);
  const textures = textureIds.map(id => doc.textures[id]);

  const imageReferences = [];
  function findImageReferences(value) {
    if (!value || typeof value !== "object") return;
    for (const [key, item] of Object.entries(value)) {
      if (key === "source" && Number.isInteger(item) && doc.images?.[item]) {
        imageReferences.push({ parent: value, key, id: item });
      } else findImageReferences(item);
    }
  }
  for (const texture of textures) findImageReferences(texture);
  const imageIds = [...new Set(imageReferences.map(reference => reference.id))].sort((a,b) => a-b);
  const imageMap = new Map(imageIds.map((id, index) => [id, index]));
  for (const reference of imageReferences) reference.parent[reference.key] = imageMap.get(reference.id);
  const images = imageIds.map(id => doc.images[id]);

  const samplerIds = [...new Set(textures.map(texture => texture.sampler)
    .filter(Number.isInteger))].sort((a,b) => a-b);
  const samplerMap = new Map(samplerIds.map((id, index) => [id, index]));
  for (const texture of textures) if (texture.sampler !== undefined) {
    assert.ok(samplerMap.has(texture.sampler), "Texture sampler points outside the GLB");
    texture.sampler = samplerMap.get(texture.sampler);
  }
  const samplers = samplerIds.map(id => doc.samplers[id]);
  const prunedImages = (doc.images ?? []).flatMap((image, id) => imageMap.has(id) ? [] : [{
    id, name: image.name, bytes: image.bufferView === undefined ? 0
      : gltf.doc.bufferViews[image.bufferView]?.byteLength ?? replacements.get(image.bufferView)?.raw.length ?? 0,
  }]);
  doc.textures = textures;
  doc.images = images;
  if (doc.samplers) doc.samplers = samplers;

  const viewReferences = [];
  function findViewReferences(value, inBufferViews = false) {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) {
      value.forEach(item => findViewReferences(item, inBufferViews));
      return;
    }
    for (const [key, item] of Object.entries(value)) {
      if (key === "bufferViews") {
        findViewReferences(item, true);
      } else if (!inBufferViews && key === "bufferView" && Number.isInteger(item) && doc.bufferViews[item]) {
        viewReferences.push({ parent: value, key, id: item });
      } else findViewReferences(item, inBufferViews);
    }
  }
  findViewReferences(doc);
  const viewIds = [...new Set(viewReferences.map(reference => reference.id))].sort((a,b) => a-b);
  const viewMap = new Map(viewIds.map((id, index) => [id, index]));
  for (const reference of viewReferences) reference.parent[reference.key] = viewMap.get(reference.id);
  const oldViews = doc.bufferViews;
  const sourceViewIds = new Map();
  const compactReplacements = new Map();
  for (const [newId, oldId] of viewIds.entries()) {
    sourceViewIds.set(newId, oldId < gltf.doc.bufferViews.length ? oldId : undefined);
    if (replacements.has(oldId)) compactReplacements.set(newId, replacements.get(oldId));
  }
  let prunedBytes = 0;
  for (const [id, view] of oldViews.entries()) {
    if (viewMap.has(id)) continue;
    const item = replacements.get(id);
    if (item) prunedBytes += align(item.raw.length);
    else {
      if (view.buffer === 0) prunedBytes += align(view.byteLength);
      if (view.extensions?.[MESHOPT]) prunedBytes += align(view.extensions[MESHOPT].byteLength);
    }
  }
  doc.bufferViews = viewIds.map(id => oldViews[id]);
  return { replacements: compactReplacements, sourceViewIds, prunedImages, prunedBytes,
    prunedTextures: (gltf.doc.textures?.length ?? 0) - textures.length,
    prunedSamplers: (gltf.doc.samplers?.length ?? 0) - samplers.length };
}

export function serialize(gltf, doc, replacements, sourceViewIds) {
  let offset = 0;
  let fallbackOffset = 0;
  const chunks = [];
  function append(bytes) {
    const start = offset;
    chunks.push(bytes, Buffer.alloc(align(bytes.length) - bytes.length));
    offset += align(bytes.length);
    return start;
  }
  for (const [id, view] of doc.bufferViews.entries()) {
    const sourceId = sourceViewIds ? sourceViewIds.get(id) : id;
    const original = sourceId === undefined ? undefined : gltf.doc.bufferViews[sourceId];
    const meshopt = view.extensions?.[MESHOPT];
    const item = replacements.get(id);
    assert.ok(original || item, "New view must have a payload");
    if (item) view.byteLength = item.raw.length;
    if (view.buffer === 0) view.byteOffset = append(item?.raw ?? slice(gltf.bin, original));
    else {
      view.byteOffset = fallbackOffset;
      fallbackOffset += align(view.byteLength);
    }
    if (!meshopt) continue;
    if (item) {
      const { raw, count, stride, mode } = item;
      assert.equal(raw.length, count * stride);
      const data = arrayBytes(MeshoptEncoder.encodeGltfBuffer(raw, count, stride, mode));
      const roundtrip = Buffer.alloc(raw.length);
      MeshoptDecoder.decodeGltfBuffer(roundtrip, count, stride, data, mode, "NONE");
      assert.ok(roundtrip.equals(raw), "Meshopt encoding changed decoded rows");
      Object.assign(meshopt, { byteOffset: append(data), byteLength: data.length,
        byteStride: stride, count, mode, filter: "NONE" });
    } else {
      meshopt.byteOffset = append(slice(gltf.bin, original.extensions[MESHOPT]));
    }
  }
  doc.buffers[0].byteLength = offset;
  if (doc.buffers[1]) doc.buffers[1].byteLength = fallbackOffset;
  const json = Buffer.from(JSON.stringify(doc));
  const padded = align(json.length);
  const output = Buffer.alloc(28 + padded + offset);
  output.write("glTF", 0, "ascii");
  output.writeUInt32LE(2, 4);
  output.writeUInt32LE(output.length, 8);
  output.writeUInt32LE(padded, 12);
  output.write("JSON", 16, "ascii");
  output.fill(32, 20, 20 + padded);
  json.copy(output, 20);
  output.writeUInt32LE(offset, 20 + padded);
  output.write("BIN\0", 24 + padded, "ascii");
  let start = 28 + padded;
  for (const chunk of chunks) {
    chunk.copy(output, start);
    start += chunk.length;
  }
  return output;
}

export function verifyRepack(original, rebuilt, replacements, sourceViewIds) {
  for (const [id, view] of rebuilt.doc.bufferViews.entries()) {
    const sourceId = sourceViewIds ? sourceViewIds.get(id) : id;
    const prior = sourceId === undefined ? undefined : original.doc.bufferViews[sourceId];
    const replacement = replacements.get(id);
    if (replacement) {
      assert.ok(decodedView(rebuilt, id).equals(replacement.raw), "Replaced buffer view did not round-trip");
    } else {
      assert.ok(prior, "Unmapped rebuilt buffer view");
      if (prior.extensions?.[MESHOPT]) {
        assert.ok(slice(original.bin, prior.extensions[MESHOPT]).equals(slice(rebuilt.bin, view.extensions[MESHOPT])),
          "Unchanged Meshopt payload differs");
      }
      if (prior.buffer === 0) {
        assert.ok(slice(original.bin, prior).equals(slice(rebuilt.bin, view)), "Unchanged buffer view payload differs");
      }
    }
  }
}
