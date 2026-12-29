import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { decodedView, glbFromBytes } from "@station-humanoid-lod-lib/glb";

const stationRequire = createRequire(import.meta.url);
const dependencyRoots = [
  process.env.OPENCLINXR_STUDY_DEPENDENCIES,
  fileURLToPath(new URL("../../../../../node_modules", import.meta.url)),
  fileURLToPath(new URL("../../../../../../../../node_modules", import.meta.url)),
].filter(Boolean);

export function dependency(name) {
  try {
    return stationRequire(name);
  } catch (error) {
    if (error.code !== "MODULE_NOT_FOUND") throw error;
  }
  for (const root of dependencyRoots) {
    const loader = createRequire(resolve(root, "_humanoidLod_.cjs"));
    try {
      return loader(name);
    } catch (error) {
      if (error.code !== "MODULE_NOT_FOUND") throw error;
    }
    let directory;
    try {
      directory = readdirSync(resolve(root, ".pnpm")).find(entry => entry.startsWith(name + "@"));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    if (directory) return loader(resolve(root, ".pnpm", directory, "node_modules", name));
  }
  throw new Error(`Install humanoid-lod's ${name} dependency before building region detail.`);
}

const components = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
const types = {
  5120: [1, "readInt8", 127], 5121: [1, "readUInt8", 255],
  5122: [2, "readInt16LE", 32767], 5123: [2, "readUInt16LE", 65535],
  5125: [4, "readUInt32LE", 4294967295], 5126: [4, "readFloatLE", 1],
};

export const digest = bytes => createHash("sha256").update(bytes).digest("hex");
export const describe = (path, bytes) => ({ path, bytes: bytes.length, sha256: digest(bytes) });

export function openGlb(bytes) {
  const gltf = glbFromBytes(bytes);
  const { doc } = gltf;
  const accessCache = new Map();
  const viewData = i => decodedView(gltf, i);

  function accessor(i) {
    if (accessCache.has(i)) return accessCache.get(i);
    const definition = doc.accessors[i];
    assert.ok(definition && types[definition.componentType] && components[definition.type], "Unsupported accessor format.");
    const [width, read, divisor] = types[definition.componentType];
    const lanes = components[definition.type];
    const itemBytes = width * lanes;
    const { count, bufferView, byteOffset = 0, sparse } = definition;
    const raw = Buffer.alloc(count * itemBytes);
    if (bufferView !== undefined) {
      const data = viewData(bufferView), stride = doc.bufferViews[bufferView].byteStride ?? itemBytes;
      assert.ok(stride >= itemBytes && byteOffset + (count - 1) * stride + itemBytes <= data.length);
      if (stride === itemBytes) data.copy(raw, 0, byteOffset, byteOffset + count * itemBytes);
      else for (let j = 0; j < count; j++) data.copy(raw, j * itemBytes, byteOffset + j * stride, byteOffset + j * stride + itemBytes);
    }
    if (sparse) {
      const { indices, values } = sparse;
      assert.ok([5121, 5123, 5125].includes(indices.componentType));
      const [keyWidth, keyRead] = types[indices.componentType];
      const keys = viewData(indices.bufferView), data = viewData(values.bufferView);
      const valueStart = values.byteOffset ?? 0, keyStart = indices.byteOffset ?? 0;
      assert.ok(keyStart + sparse.count * keyWidth <= keys.length);
      assert.ok(valueStart + sparse.count * itemBytes <= data.length);
      let previous = -1;
      for (let j = 0; j < sparse.count; j++) {
        const key = keys[keyRead](keyStart + j * keyWidth);
        assert.ok(key > previous && key < count);
        data.copy(raw, key * itemBytes, valueStart + j * itemBytes, valueStart + (j + 1) * itemBytes);
        previous = key;
      }
    }
    const result = {
      count, signature: [definition.type, definition.componentType, definition.normalized ?? false],
      raw, itemBytes,
      get: (row, lane = 0) => {
        const value = raw[read](row * itemBytes + lane * width);
        return definition.normalized ? Math.max(-1, value / divisor) : value;
      },
      key: row => raw.toString("hex", row * itemBytes, (row + 1) * itemBytes),
    };
    accessCache.set(i, result);
    return result;
  }

  return { doc, viewData, accessor };
}
