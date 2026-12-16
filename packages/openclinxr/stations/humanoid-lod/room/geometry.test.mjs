import assert from "node:assert/strict";
import { test } from "node:test";
import { makeRoomTier } from "./build.mjs";
import { align, arrayBytes, decodedView, glbFromBytes } from "./glb.mjs";

async function fixture({ foreignMorph = false, unusedResources = false } = {}) {
  const side = 21;
  const vertexCount = side * side + Number(foreignMorph);
  const positions = new Float32Array(vertexCount * 3);
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
    const vertex = y * side + x;
    positions[vertex * 3] = x / (side - 1);
    positions[vertex * 3 + 1] = y / (side - 1);
  }
  if (foreignMorph) {
    positions[(vertexCount - 1) * 3] = 0.5;
    positions[(vertexCount - 1) * 3 + 1] = 0.5;
  }
  const selected = [];
  for (let y = 0; y < side - 1; y++) for (let x = 0; x < side - 1; x++) {
    const a = y * side + x;
    const b = a + 1;
    const c = a + side;
    const d = c + 1;
    selected.push(a, b, d, a, d, c);
  }
  const selectedIndices = Uint16Array.from(selected);
  const retainedIndices = Uint16Array.from([0, 1, 2]);
  const retainedPositions = new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0]);
  const morph = foreignMorph ? new Float32Array(vertexCount * 3) : null;
  if (morph) morph[(vertexCount - 1) * 3] = 0.1;
  const positionBytes = arrayBytes(positions);
  const selectedBytes = arrayBytes(selectedIndices);
  const retainedBytes = arrayBytes(retainedIndices);
  const retainedPositionBytes = arrayBytes(retainedPositions);
  const morphBytes = morph && arrayBytes(morph);
  const sharedIndices = Buffer.concat([selectedBytes, retainedBytes]);
  const chunks = [];
  let binLength = 0;
  const append = bytes => {
    const byteOffset = binLength;
    chunks.push(bytes, Buffer.alloc(align(bytes.length) - bytes.length));
    binLength += align(bytes.length);
    return byteOffset;
  };
  const positionOffset = append(positionBytes);
  const indexOffset = append(sharedIndices);
  const retainedPositionOffset = append(retainedPositionBytes);
  const morphOffset = morphBytes && append(morphBytes);
  const unusedImage = Buffer.from([1, 2, 3, 4]);
  const usedImage = Buffer.from([5, 6, 7, 8]);
  const orphan = Buffer.from([9, 10, 11, 12, 13]);
  const unusedImageOffset = unusedResources && append(unusedImage);
  const usedImageOffset = unusedResources && append(usedImage);
  const orphanOffset = unusedResources && append(orphan);
  const bin = Buffer.concat(chunks);
  const doc = {
    asset: { version: "2.0" },
    buffers: [{ byteLength: bin.length }],
    bufferViews: [
      { buffer: 0, byteOffset: positionOffset, byteLength: positionBytes.length, target: 34962 },
      { buffer: 0, byteOffset: indexOffset, byteLength: sharedIndices.length, target: 34963 },
      { buffer: 0, byteOffset: retainedPositionOffset, byteLength: retainedPositionBytes.length, target: 34962 },
      ...(morphBytes ? [{ buffer: 0, byteOffset: morphOffset, byteLength: morphBytes.length, target: 34962 }] : []),
      ...(unusedResources ? [
        { buffer: 0, byteOffset: unusedImageOffset, byteLength: unusedImage.length },
        { buffer: 0, byteOffset: usedImageOffset, byteLength: usedImage.length },
        { buffer: 0, byteOffset: orphanOffset, byteLength: orphan.length },
      ] : []),
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: vertexCount, type: "VEC3", min: [0, 0, 0], max: [1, 1, 0] },
      { bufferView: 1, byteOffset: 0, componentType: 5123, count: selectedIndices.length, type: "SCALAR" },
      { bufferView: 1, byteOffset: selectedBytes.length, componentType: 5123, count: retainedIndices.length, type: "SCALAR" },
      { bufferView: 2, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [1, 1, 0] },
      ...(morphBytes ? [{ bufferView: 3, componentType: 5126, count: vertexCount, type: "VEC3" }] : []),
    ],
    materials: [{ name: "skin", ...(unusedResources && {
      pbrMetallicRoughness: { baseColorTexture: { index: 1 } },
      extensions: { OPENCLINXR_skin_shade: { detailNormalTexture: { index: 1,
        extensions: { KHR_texture_transform: { offset: [0.25, 0.5] } } } } },
    }) }, { name: "boots" }],
    ...(unusedResources && {
      images: [
        { name: "unused", mimeType: "image/png", bufferView: 3 + Number(foreignMorph) },
        { name: "used", mimeType: "image/png", bufferView: 4 + Number(foreignMorph) },
      ],
      textures: [{ source: 0, sampler: 0 }, { source: 1, sampler: 1 }],
      samplers: [{ wrapS: 33071 }, { wrapS: 10497 }],
    }),
    meshes: [{ name: "actor", primitives: [
      { attributes: { POSITION: 0 }, indices: 1, material: 0,
        ...(morphBytes && { targets: [{ POSITION: 4 }] }) },
      { attributes: { POSITION: 3 }, indices: 2, material: 1 },
    ] }],
    nodes: [{ mesh: 0, skin: 0 }, { name: "root" }],
    skins: [{ joints: [1] }],
    scenes: [{ nodes: [0, 1] }],
    scene: 0,
  };
  const json = Buffer.from(JSON.stringify(doc));
  const jsonLength = align(json.length);
  const glb = Buffer.alloc(28 + jsonLength + bin.length);
  glb.write("glTF", 0, "ascii");
  glb.writeUInt32LE(2, 4);
  glb.writeUInt32LE(glb.length, 8);
  glb.writeUInt32LE(jsonLength, 12);
  glb.write("JSON", 16, "ascii");
  glb.fill(32, 20, 20 + jsonLength);
  json.copy(glb, 20);
  glb.writeUInt32LE(bin.length, 20 + jsonLength);
  glb.write("BIN\0", 24 + jsonLength, "ascii");
  bin.copy(glb, 28 + jsonLength);
  return { glb, retainedBytes };
}

test("decimates an offset index accessor without mutating its shared buffer view", async () => {
  const { glb, retainedBytes } = await fixture();
  const source = glbFromBytes(glb);
  const profile = { regions: [] };
  const tier = { textureMax: 0, retainRatio: 0.25, errorLimit: 0.2, decimateMaterialNames: ["skin"] };
  const result = await makeRoomTier(glb, source, profile, tier);
  const simplified = result.primitives.find(item => item.material === "skin");
  assert.equal(simplified.reason, "simplified");
  assert.ok(simplified.after < simplified.before);
  assert.equal(result.mode, "geometry-only");

  const output = glbFromBytes(result.bytes);
  const selectedAccessor = output.doc.accessors[output.doc.meshes[0].primitives[0].indices];
  const retainedAccessor = output.doc.accessors[output.doc.meshes[0].primitives[1].indices];
  assert.notEqual(selectedAccessor.bufferView, retainedAccessor.bufferView);
  assert.equal(retainedAccessor.bufferView, 1);
  const retainedView = decodedView(output, retainedAccessor.bufferView);
  const start = retainedAccessor.byteOffset ?? 0;
  assert.ok(retainedView.subarray(start, start + retainedBytes.length).equals(retainedBytes));
  assert.ok(decodedView(output, 1).equals(decodedView(source, 1)));
});

test("ignores morph-active rows that the primitive source indices do not reference", async () => {
  const { glb } = await fixture({ foreignMorph: true });
  const source = glbFromBytes(glb);
  const profile = { regions: [] };
  const tier = { textureMax: 0, retainRatio: 0.25, errorLimit: 0.2, decimateMaterialNames: ["skin"] };
  const result = await makeRoomTier(glb, source, profile, tier);
  const simplified = result.primitives.find(item => item.material === "skin");
  assert.equal(simplified.reason, "simplified");
  assert.ok(simplified.after < simplified.before);
  assert.equal(result.mode, "geometry-only");
});

test("prunes unreachable material resources and orphaned views while remapping extension references", async () => {
  const { glb } = await fixture({ unusedResources: true });
  const source = glbFromBytes(glb);
  const result = await makeRoomTier(glb, source, { regions: [] },
    { textureMax: 0, retainRatio: 1, errorLimit: 0.2 });
  const output = glbFromBytes(result.bytes);

  assert.equal(result.mode, "pruned");
  assert.deepEqual(result.prunedImages, [{ id: 0, name: "unused", bytes: 4 }]);
  assert.equal(result.prunedBytes, 12);
  assert.equal(output.doc.images.length, 1);
  assert.equal(output.doc.images[0].name, "used");
  assert.equal(output.doc.textures.length, 1);
  assert.equal(output.doc.samplers.length, 1);
  assert.equal(output.doc.textures[0].source, 0);
  assert.equal(output.doc.textures[0].sampler, 0);
  assert.equal(output.doc.materials[0].pbrMetallicRoughness.baseColorTexture.index, 0);
  assert.equal(output.doc.materials[0].extensions.OPENCLINXR_skin_shade.detailNormalTexture.index, 0);
  assert.deepEqual(output.doc.materials[0].extensions.OPENCLINXR_skin_shade
    .detailNormalTexture.extensions.KHR_texture_transform.offset, [0.25, 0.5]);
  assert.equal(output.doc.bufferViews.length, 4);
  assert.equal(output.doc.images[0].bufferView, 3);
  assert.ok(decodedView(output, 3).equals(Buffer.from([5, 6, 7, 8])));
});

test("drops selected material indices without changing attributes or morph targets", async () => {
  const { glb } = await fixture({ foreignMorph: true });
  const source = glbFromBytes(glb);
  const original = source.doc.meshes[0].primitives[0];
  const result = await makeRoomTier(glb, source, { regions: [] },
    { textureMax: 0, retainRatio: 1, errorLimit: 0.2, dropMaterialNames: ["skin"] });
  const output = glbFromBytes(result.bytes);
  const dropped = output.doc.meshes[0].primitives[0];
  const index = output.doc.accessors[dropped.indices];
  const indexBytes = decodedView(output, index.bufferView);
  const indices = Array.from(new Uint16Array(indexBytes.buffer, indexBytes.byteOffset, index.count));
  const receipt = result.primitives.find(item => item.material === "skin");

  assert.ok(output.doc.accessors.every(accessor => accessor.count >= 1));
  assert.equal(receipt.reason, "dropped-by-profile");
  assert.equal(receipt.after, 0);
  assert.equal(result.triangles, 1);
  assert.deepEqual(dropped.attributes, original.attributes);
  assert.deepEqual(dropped.targets, original.targets);
  assert.equal(index.count, 3);
  assert.equal(index.componentType, 5123);
  assert.notEqual(index.bufferView, source.doc.accessors[original.indices].bufferView);
  assert.deepEqual(indices, [0, 0, 0]);
});

test("keeps full-material geometry exact when a drop selector overlaps it", async () => {
  const { glb } = await fixture();
  const source = glbFromBytes(glb);
  const profile = { regions: [{ name: "face", min: [0, 0, -1], max: [1, 1, 1],
    fullMaterialNames: ["skin"] }] };
  const result = await makeRoomTier(glb, source, profile,
    { textureMax: 0, retainRatio: 0.25, errorLimit: 0.2, dropMaterialNames: ["skin"] });
  const output = glbFromBytes(result.bytes);
  const primitive = output.doc.meshes[0].primitives[0];

  assert.equal(result.primitives.find(item => item.material === "skin").reason, "protected-material");
  assert.deepEqual(output.doc.accessors[primitive.indices], source.doc.accessors[1]);
  assert.ok(decodedView(output, output.doc.accessors[primitive.indices].bufferView)
    .equals(decodedView(source, source.doc.accessors[1].bufferView)));
});

test("applies a per-material retain ratio when the tier default retains geometry", async () => {
  const { glb } = await fixture();
  const source = glbFromBytes(glb);
  const result = await makeRoomTier(glb, source, { regions: [] },
    { textureMax: 0, retainRatio: 1, retainRatioByMaterial: { skin: 0.25 }, errorLimit: 0.2 });
  const skin = result.primitives.find(item => item.material === "skin");
  const boots = result.primitives.find(item => item.material === "boots");

  assert.equal(skin.reason, "simplified");
  assert.ok(skin.after < skin.before);
  assert.equal(boots.reason, "retained-by-profile");
});
