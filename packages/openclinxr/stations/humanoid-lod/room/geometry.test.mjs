import assert from "node:assert/strict";
import { test } from "node:test";
import { makeRoomTier } from "./build.mjs";
import { align, arrayBytes, decodedView, glbFromBytes } from "./glb.mjs";

async function fixture({ foreignMorph = false } = {}) {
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
  const bin = Buffer.concat(chunks);
  const doc = {
    asset: { version: "2.0" },
    buffers: [{ byteLength: bin.length }],
    bufferViews: [
      { buffer: 0, byteOffset: positionOffset, byteLength: positionBytes.length, target: 34962 },
      { buffer: 0, byteOffset: indexOffset, byteLength: sharedIndices.length, target: 34963 },
      { buffer: 0, byteOffset: retainedPositionOffset, byteLength: retainedPositionBytes.length, target: 34962 },
      ...(morphBytes ? [{ buffer: 0, byteOffset: morphOffset, byteLength: morphBytes.length, target: 34962 }] : []),
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: vertexCount, type: "VEC3", min: [0, 0, 0], max: [1, 1, 0] },
      { bufferView: 1, byteOffset: 0, componentType: 5123, count: selectedIndices.length, type: "SCALAR" },
      { bufferView: 1, byteOffset: selectedBytes.length, componentType: 5123, count: retainedIndices.length, type: "SCALAR" },
      { bufferView: 2, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [1, 1, 0] },
      ...(morphBytes ? [{ bufferView: 3, componentType: 5126, count: vertexCount, type: "VEC3" }] : []),
    ],
    materials: [{ name: "skin" }, { name: "boots" }],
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
