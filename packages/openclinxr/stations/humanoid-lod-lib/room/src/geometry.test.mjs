import assert from "node:assert/strict";
import { test } from "node:test";
import { makeRoomTier, triangleCount } from "@station-humanoid-lod-lib/room";
import { arrayBytes, decodedView, glbFromBytes } from "@station-humanoid-lod-lib/glb";
// Fixture construction helper, inlined unchanged from glb.mjs: `align` stays
// unpublished in @station-humanoid-lod-lib/glb (its only users are glb.mjs
// itself and this fixture builder), so the test carries its own copy.
const align = value => Math.ceil(value / 4) * 4;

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
  const retainedView = decodedView(output, retainedAccessor.bufferView);
  const start = retainedAccessor.byteOffset ?? 0;
  assert.ok(retainedView.subarray(start, start + retainedBytes.length).equals(retainedBytes));
  assert.ok(retainedView.equals(decodedView(source, source.doc.accessors[2].bufferView)));
});

test("keeps a body with fewer triangles even when its file is larger than the source", async () => {
  const { glb } = await fixture();
  const source = glbFromBytes(glb);
  // The simplified indices get their own view while the shared one stays, so the file grows.
  const result = await makeRoomTier(glb, source, { regions: [] },
    { textureMax: 0, retainRatio: 0.25, errorLimit: 0.2, decimateMaterialNames: ["skin"], compactVertices: false });
  assert.ok(result.bytes.length > glb.length);
  assert.ok(result.triangles < triangleCount(source));
  assert.equal(result.mode, "geometry-only");
});

test("returns the source when a rebuild draws as many triangles and saves nothing", async () => {
  const { glb } = await fixture();
  const source = glbFromBytes(glb);
  const result = await makeRoomTier(glb, source, { regions: [] }, { textureMax: 0, retainRatio: 1, errorLimit: 0.2 });
  assert.equal(result.mode, "source");
  assert.equal(result.bytes, glb);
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

function morphCompactionFixture() {
  const side = 9;
  const vertexCount = side * side;
  const positions = new Float32Array(vertexCount * 3);
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
    const vertex = y * side + x;
    positions[vertex * 3] = x / (side - 1);
    positions[vertex * 3 + 1] = y / (side - 1);
  }
  const selected = [];
  for (let y = 0; y < side - 1; y++) for (let x = 0; x < side - 1; x++) {
    const a = y * side + x;
    selected.push(a, a + 1, a + side + 1, a, a + side + 1, a + side);
  }
  const joints = new Uint16Array(vertexCount * 4);
  const weights = new Float32Array(vertexCount * 4);
  for (let v = 0; v < vertexCount; v++) {
    joints[v * 4] = v % 5;
    weights[v * 4] = 1;
  }
  const mouth = new Float32Array(vertexCount * 3);
  for (const v of [10, 20, 30]) mouth[v * 3 + 1] = 0.05;
  const sparseVerts = [5, 15, 25];
  const sparseKeys = Uint16Array.from(sparseVerts);
  const sparseValues = new Float32Array(sparseVerts.flatMap(v =>
    [v * 0.001 + 0.011, v * 0.002 + 0.013, v * 0.003 + 0.017]));
  const closure = new Float32Array(vertexCount * 3);
  for (const v of [12, 22, 32]) closure[v * 3 + 2] = 0.04;
  const parts = [arrayBytes(positions), arrayBytes(Uint16Array.from(selected)), arrayBytes(joints),
    arrayBytes(weights), arrayBytes(mouth), arrayBytes(sparseKeys), arrayBytes(sparseValues), arrayBytes(closure)];
  const chunks = [];
  let binLength = 0;
  const offsets = parts.map(bytes => {
    const byteOffset = binLength;
    chunks.push(bytes, Buffer.alloc(align(bytes.length) - bytes.length));
    binLength += align(bytes.length);
    return byteOffset;
  });
  const bin = Buffer.concat(chunks);
  const doc = {
    asset: { version: "2.0" },
    buffers: [{ byteLength: bin.length }],
    bufferViews: parts.map((bytes, i) => ({ buffer: 0, byteOffset: offsets[i], byteLength: bytes.length,
      target: i === 1 || i === 5 ? 34963 : 34962 })),
    accessors: [
      { bufferView: 0, componentType: 5126, count: vertexCount, type: "VEC3", min: [0, 0, 0], max: [1, 1, 0] },
      { bufferView: 1, componentType: 5123, count: selected.length, type: "SCALAR" },
      { bufferView: 2, componentType: 5123, count: vertexCount, type: "VEC4" },
      { bufferView: 3, componentType: 5126, count: vertexCount, type: "VEC4" },
      { bufferView: 4, componentType: 5126, count: vertexCount, type: "VEC3" },
      { componentType: 5126, count: vertexCount, type: "VEC3",
        sparse: { count: sparseVerts.length,
          indices: { bufferView: 5, componentType: 5123 },
          values: { bufferView: 6 } } },
      { bufferView: 7, componentType: 5126, count: vertexCount, type: "VEC3" },
    ],
    materials: [{ name: "skin" }],
    meshes: [{ name: "actor", extras: { targetNames: ["mouth-open", "viseme_aa", "eye-left-closure"] },
      primitives: [{ attributes: { POSITION: 0, JOINTS_0: 2, WEIGHTS_0: 3 }, indices: 1, material: 0,
        targets: [{ POSITION: 4 }, { POSITION: 5 }, { POSITION: 6 }] }] }],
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
  return { glb, positions, sparseValues };
}

function denseVec3Keys(gltf, accessorId) {
  const accessor = gltf.doc.accessors[accessorId];
  const view = decodedView(gltf, accessor.bufferView);
  const start = accessor.byteOffset ?? 0;
  const data = new Float32Array(view.buffer, view.byteOffset + start, accessor.count * 3);
  return Array.from({ length: accessor.count }, (_, i) =>
    [data[i * 3], data[i * 3 + 1], data[i * 3 + 2]].join(","));
}

test("room tier keeps only selected morph targets and restores their influences by name", async () => {
  const { glb, positions } = morphCompactionFixture();
  const source = glbFromBytes(glb);
  const keep = ["mouth-open", "eye-left-closure"];
  const tier = { textureMax: 0, retainRatio: 0.25, errorLimit: 0.2, decimateMaterialNames: ["skin"],
    keepMorphTargetNames: keep };
  const result = await makeRoomTier(glb, source, { regions: [] }, tier);
  const skin = result.primitives.find(item => item.material === "skin");
  assert.equal(skin.reason, "simplified");
  assert.deepEqual(skin.morphTargets, { before: 3, after: 2 });
  assert.deepEqual(result.morphTargets, { before: 3, after: 2 });

  const output = glbFromBytes(result.bytes);
  const mesh = output.doc.meshes[0];
  const primitive = mesh.primitives[0];
  assert.deepEqual(mesh.extras.targetNames, keep);
  assert.equal(primitive.targets.length, 2);
  const sourceRows = [denseVec3Keys(source, 4), denseVec3Keys(source, 6)].map(rows => new Set(rows));
  [primitive.targets[0].POSITION, primitive.targets[1].POSITION].forEach((accessorId, i) => {
    for (const row of denseVec3Keys(output, accessorId)) assert.ok(sourceRows[i].has(row));
  });
  const positionsSet = new Set(denseVec3Keys(source, 0));
  for (const row of denseVec3Keys(output, primitive.attributes.POSITION)) {
    assert.ok(positionsSet.has(row));
  }

  const unfiltered = await makeRoomTier(glb, source, { regions: [] },
    { ...tier, keepMorphTargetNames: undefined });
  assert.equal(unfiltered.morphTargets.after, 3);
  assert.ok(result.bytes.length < unfiltered.bytes.length);

  // The swap restores kept influences by name, so a reordered, smaller tier keeps them.
  const live = { "mouth-open": 0.4, viseme_aa: 0.7, "eye-left-closure": 0.15 };
  const restored = Object.fromEntries(mesh.extras.targetNames
    .map(name => [name, live[name] ?? 0]));
  assert.deepEqual(restored, { "mouth-open": 0.4, "eye-left-closure": 0.15 });
});

test("compaction drops unreferenced vertices and keeps rendered positions", async () => {
  const { glb, positions, sparseValues } = morphCompactionFixture();
  const source = glbFromBytes(glb);
  const result = await makeRoomTier(glb, source, { regions: [] },
    { textureMax: 0, retainRatio: 0.25, errorLimit: 0.2, decimateMaterialNames: ["skin"] });
  const skin = result.primitives.find(item => item.material === "skin");
  assert.equal(skin.reason, "simplified");
  assert.ok(skin.vertices < skin.sourceVertices);

  const output = glbFromBytes(result.bytes);
  const primitive = output.doc.meshes[0].primitives[0];
  const positionAccessor = output.doc.accessors[primitive.attributes.POSITION];
  assert.equal(positionAccessor.count, skin.vertices);
  const sourceSet = new Set(denseVec3Keys(source, 0));
  const outputRows = denseVec3Keys(output, primitive.attributes.POSITION);
  assert.equal(outputRows.length, skin.vertices);
  for (const row of outputRows) assert.ok(sourceSet.has(row));

  const indexAccessor = output.doc.accessors[primitive.indices];
  const indexBytes = decodedView(output, indexAccessor.bufferView);
  const start = indexAccessor.byteOffset ?? 0;
  const IndexArray = indexAccessor.componentType === 5123 ? Uint16Array : Uint32Array;
  const indices = new IndexArray(indexBytes.buffer, indexBytes.byteOffset + start, indexAccessor.count);
  assert.ok(indices.every(value => value < positionAccessor.count));
  for (const corner of indices) assert.ok(sourceSet.has(outputRows[corner]));

  for (const key of ["JOINTS_0", "WEIGHTS_0"]) {
    assert.equal(output.doc.accessors[primitive.attributes[key]].count, positionAccessor.count);
  }
  const sourceSparseSet = new Set(Array.from({ length: sparseValues.length / 3 },
    (_, i) => [sparseValues[i * 3], sparseValues[i * 3 + 1], sparseValues[i * 3 + 2]].join(",")));
  for (const target of primitive.targets) {
    const accessor = output.doc.accessors[target.POSITION];
    assert.equal(accessor.count, positionAccessor.count);
    if (accessor.sparse) {
      const keyBytes = decodedView(output, accessor.sparse.indices.bufferView);
      const keys = new Uint16Array(keyBytes.buffer, keyBytes.byteOffset, accessor.sparse.count);
      assert.ok(keys.every(value => value < positionAccessor.count));
      const valueBytes = decodedView(output, accessor.sparse.values.bufferView);
      const values = new Float32Array(valueBytes.buffer, valueBytes.byteOffset, accessor.sparse.count * 3);
      for (let i = 0; i < accessor.sparse.count; i++) {
        assert.ok(sourceSparseSet.has([values[i * 3], values[i * 3 + 1], values[i * 3 + 2]].join(",")));
      }
    }
  }
  assert.ok(positions.length > 0);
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

function sharedSparseViewFixture() {
  const vertexCount = 6;
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0, 0, 0, 1, 1, 0, 1]);
  const indices = new Uint16Array([0, 1, 2, 3, 4, 5]);
  const keepKeys = Uint16Array.from([0, 1]);
  const keepValues = new Float32Array([7.25, 0, 0, 0, 8.5, 0]);
  const dropKeys = Uint16Array.from([4, 5]);
  const dropValues = new Float32Array([0, 0, 9.75, 0, 10.5, 0]);
  const keepKeyBytes = arrayBytes(keepKeys);
  const dropKeyBytes = arrayBytes(dropKeys);
  const keepValueBytes = arrayBytes(keepValues);
  const dropValueBytes = arrayBytes(dropValues);
  const shared = Buffer.concat([keepKeyBytes, dropKeyBytes, keepValueBytes, dropValueBytes]);
  const parts = [arrayBytes(positions), arrayBytes(indices), shared];
  const chunks = [];
  let binLength = 0;
  const offsets = parts.map(bytes => {
    const byteOffset = binLength;
    chunks.push(bytes, Buffer.alloc(align(bytes.length) - bytes.length));
    binLength += align(bytes.length);
    return byteOffset;
  });
  const bin = Buffer.concat(chunks);
  const doc = {
    asset: { version: "2.0" },
    buffers: [{ byteLength: bin.length }],
    bufferViews: [
      { buffer: 0, byteOffset: offsets[0], byteLength: parts[0].length, target: 34962 },
      { buffer: 0, byteOffset: offsets[1], byteLength: parts[1].length, target: 34963 },
      { buffer: 0, byteOffset: offsets[2], byteLength: parts[2].length },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: vertexCount, type: "VEC3", min: [0, 0, 0], max: [1, 1, 1] },
      { bufferView: 1, componentType: 5123, count: indices.length, type: "SCALAR" },
      { componentType: 5126, count: vertexCount, type: "VEC3",
        sparse: { count: keepKeys.length,
          indices: { bufferView: 2, byteOffset: 0, componentType: 5123 },
          values: { bufferView: 2, byteOffset: keepKeyBytes.length + dropKeyBytes.length } } },
      { componentType: 5126, count: vertexCount, type: "VEC3",
        sparse: { count: dropKeys.length,
          indices: { bufferView: 2, byteOffset: keepKeyBytes.length, componentType: 5123 },
          values: { bufferView: 2, byteOffset: keepKeyBytes.length + dropKeyBytes.length + keepValueBytes.length } } },
    ],
    materials: [{ name: "skin" }],
    meshes: [{ name: "actor", extras: { targetNames: ["keep-me", "drop-me"] },
      primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0,
        targets: [{ POSITION: 2 }, { POSITION: 3 }] }] }],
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
  return { glb, keepValues, dropValueBytes };
}

test("kept sparse morph targets leave no bytes of dropped targets sharing their view", async () => {
  const { glb, keepValues, dropValueBytes } = sharedSparseViewFixture();
  const source = glbFromBytes(glb);
  const result = await makeRoomTier(glb, source, { regions: [] },
    { textureMax: 0, retainRatio: 1, errorLimit: 0.2, keepMorphTargetNames: ["keep-me"] });
  assert.deepEqual(result.morphTargets, { before: 2, after: 1 });
  assert.equal(result.mode, "geometry-only");

  const output = glbFromBytes(result.bytes);
  const mesh = output.doc.meshes[0];
  const primitive = mesh.primitives[0];
  assert.deepEqual(mesh.extras.targetNames, ["keep-me"]);
  assert.equal(primitive.targets.length, 1);
  const kept = output.doc.accessors[primitive.targets[0].POSITION];
  assert.equal(kept.sparse.count, 2);
  assert.equal(output.doc.bufferViews[kept.sparse.indices.bufferView].byteLength, 2 * 2);
  assert.equal(output.doc.bufferViews[kept.sparse.values.bufferView].byteLength, 2 * 3 * 4);
  const keptValues = new Float32Array(decodedView(output, kept.sparse.values.bufferView).buffer,
    decodedView(output, kept.sparse.values.bufferView).byteOffset, kept.sparse.count * 3);
  assert.deepEqual(Array.from(keptValues), Array.from(keepValues));
  assert.equal(result.bytes.indexOf(dropValueBytes), -1);
  assert.equal(output.doc.bufferViews.length, 4);
});
