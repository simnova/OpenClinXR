import assert from "node:assert/strict";
import { MESHOPT, MeshoptSimplifier, arrayBytes, decodedView } from "./glb.mjs";

const component = {
  5120: [1, "readInt8", 127], 5121: [1, "readUInt8", 255],
  5122: [2, "readInt16LE", 32767], 5123: [2, "readUInt16LE", 65535],
  5125: [4, "readUInt32LE", 4294967295], 5126: [4, "readFloatLE", 1],
};
const widths = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
const unsigned = new Set([5121, 5123, 5125]);
const skinKey = /^JOINTS_\d+$/;
const triangleKey = (a, b, c) => a < b && a < c ? [a,b,c].join(",")
  : b < c ? [b,c,a].join(",") : [c,a,b].join(",");

function rowBytes(accessor) {
  return widths[accessor.type] * component[accessor.componentType]?.[0];
}

function sparseEntries(source, accessor) {
  const sparse = accessor.sparse;
  const { indices, values } = sparse;
  assert.ok(unsigned.has(indices.componentType), "Invalid sparse index component type");
  const keys = decodedView(source, indices.bufferView);
  const data = decodedView(source, values.bufferView);
  const [keyWidth, read] = component[indices.componentType];
  const stride = rowBytes(accessor);
  const keyOffset = indices.byteOffset ?? 0;
  const dataOffset = values.byteOffset ?? 0;
  assert.ok(sparse.count > 0 && sparse.count <= accessor.count && keyOffset >= 0 && dataOffset >= 0
    && keyOffset + sparse.count * keyWidth <= keys.length && dataOffset + sparse.count * stride <= data.length,
  "Sparse accessor is outside its views");
  const ids = [];
  for (let i = 0; i < sparse.count; i++) {
    const vertex = keys[read](keyOffset + i * keyWidth);
    assert.ok(vertex < accessor.count && (!i || vertex > ids.at(-1)), "Invalid sparse vertex ordering");
    ids.push(vertex);
  }
  return { ids, data, dataOffset };
}

function readRows(source, accessor, Result = Float32Array) {
  const [bytes, read, divisor] = component[accessor.componentType];
  const width = widths[accessor.type];
  const stride = width * bytes;
  assert.ok(width && Number.isInteger(accessor.count) && accessor.count > 0);
  const result = new Result(accessor.count * width);
  function readRow(data, offset, vertex) {
    for (let col = 0; col < width; col++) {
      const value = data[read](offset + col * bytes);
      assert.ok(Number.isFinite(value), "Accessor has non-finite component");
      result[vertex * width + col] = accessor.normalized ? Math.max(-1, value / divisor) : value;
    }
  }
  if (accessor.bufferView !== undefined) {
    const view = source.doc.bufferViews[accessor.bufferView];
    const raw = decodedView(source, accessor.bufferView);
    const start = accessor.byteOffset ?? 0;
    const rowStride = view.byteStride ?? stride;
    assert.ok(start >= 0 && rowStride >= stride && start + (accessor.count - 1) * rowStride + stride <= raw.length,
      "Accessor exceeds buffer view");
    for (let i = 0; i < accessor.count; i++) readRow(raw, start + i * rowStride, i);
  }
  if (accessor.sparse) {
    const { ids, data, dataOffset } = sparseEntries(source, accessor);
    ids.forEach((vertex, i) => readRow(data, dataOffset + i * stride, vertex));
  }
  return result;
}

function countReferences(doc) {
  const accessors = Array(doc.accessors.length).fill(0);
  const views = Array(doc.bufferViews.length).fill(0);
  const use = values => { for (const id of values) if (id !== undefined) accessors[id]++; };
  for (const mesh of doc.meshes) for (const p of mesh.primitives) {
    use([p.indices, ...Object.values(p.attributes), ...(p.targets ?? []).flatMap(Object.values)]);
    const draco = p.extensions?.KHR_draco_mesh_compression;
    if (draco) views[draco.bufferView]++;
  }
  for (const anim of doc.animations ?? []) for (const s of anim.samplers) use([s.input, s.output]);
  for (const skin of doc.skins) use([skin.inverseBindMatrices]);
  for (const node of doc.nodes) use(Object.values(node.extensions?.EXT_mesh_gpu_instancing?.attributes ?? {}));
  for (const a of doc.accessors) {
    if (a.bufferView !== undefined) views[a.bufferView]++;
    if (a.sparse) {
      views[a.sparse.indices.bufferView]++;
      views[a.sparse.values.bufferView]++;
    }
  }
  for (const image of doc.images ?? []) if (image.bufferView !== undefined) views[image.bufferView]++;
  return { accessors, views };
}

function compactable(source, ids, references) {
  return ids.every(id => {
    const a = source.doc.accessors[id];
    if (references.accessors[id] !== 1) return false;
    if (a.bufferView !== undefined) {
      const view = source.doc.bufferViews[a.bufferView];
      const stride = rowBytes(a);
      if (references.views[a.bufferView] !== 1 || a.byteOffset || !stride || stride % 4
        || (view.byteStride ?? stride) !== stride || view.byteLength !== stride * a.count) return false;
    }
    if (a.sparse) {
      const { indices } = a.sparse;
      if (references.views[indices.bufferView] !== 1 || indices.byteOffset) return false;
      const [stride] = component[indices.componentType];
      if (source.doc.bufferViews[indices.bufferView].byteLength !== stride * a.sparse.count) return false;
    }
    return true;
  });
}

function setFloatBounds(accessor, data) {
  const width = widths[accessor.type];
  const min = Array(width).fill(Infinity);
  const max = Array(width).fill(-Infinity);
  const [size, read] = component[accessor.componentType];
  for (let index = 0; index < data.length / size; index++) {
    const c = index % width;
    const value = data[read](index * size);
    min[c] = Math.min(min[c], value);
    max[c] = Math.max(max[c], value);
  }
  accessor.min = min;
  accessor.max = max;
}

function compact(source, doc, ids, indices) {
  const vertices = Uint32Array.from(new Set(indices)).sort();
  const remap = new Map();
  vertices.forEach((id, i) => remap.set(id, i));
  const rows = new Map();
  const updated = new Map();
  for (const id of ids) {
    const accessor = structuredClone(doc.accessors[id]);
    accessor.count = vertices.length;
    if (accessor.bufferView !== undefined) {
      const sourceRows = decodedView(source, accessor.bufferView);
      const stride = rowBytes(accessor);
      const raw = Buffer.alloc(vertices.length * stride);
      vertices.forEach((from, to) => sourceRows.copy(raw, to * stride, from * stride, (from + 1) * stride));
      if ((accessor.min || accessor.max) && !accessor.sparse) setFloatBounds(accessor, raw);
      // A combined dense and sparse accessor needs bounds recomputed after overrides.
      if ((accessor.min || accessor.max) && accessor.sparse) return null;
      rows.set(accessor.bufferView, { raw, count: vertices.length, stride, mode: "ATTRIBUTES" });
    }
    if (accessor.sparse) {
      const { ids: sourceIds } = sparseEntries(source, source.doc.accessors[id]);
      const newIds = sourceIds.map(value => remap.get(value));
      if (newIds.some(value => value === undefined)) return null;
      const { indices: keys } = accessor.sparse;
      const [stride] = component[keys.componentType];
      const raw = Buffer.alloc(newIds.length * stride);
      const write = stride === 4 ? "writeUInt32LE" : stride === 2 ? "writeUInt16LE" : "writeUInt8";
      newIds.forEach((v, i) => raw[write](v, i * stride));
      if (stride === 1 && doc.bufferViews[keys.bufferView].extensions?.[MESHOPT]) return null;
      rows.set(keys.bufferView, { raw, count: newIds.length, stride, mode: "INDICES" });
    }
    updated.set(id, accessor);
  }
  const output = indices.map(value => remap.get(value));
  assert.ok(output.every((value,i) => vertices[value] === indices[i]), "Compaction changed triangle identity");
  return { output, rows, updated, vertices: vertices.length };
}

function protectedTriangle(index, position, regions) {
  return regions.some(({ min, max }) => {
    for (let c = 0; c < 3; c++) {
      const a = position[3 * index[0] + c], b = position[3 * index[1] + c], z = position[3 * index[2] + c];
      if (Math.min(a,b,z) > max[c] || Math.max(a,b,z) < min[c]) return false;
    }
    return true;
  });
}

function makeAttributes(source, primitive, count) {
  const sets = [];
  const weights = [];
  for (const [key, strength] of [["NORMAL", .3], ["TEXCOORD_0", 1]]) {
    const id = primitive.attributes[key];
    if (id === undefined) continue;
    const accessor = source.doc.accessors[id];
    const width = widths[accessor.type];
    assert.equal(accessor.count, count, "Attribute row count differs");
    sets.push({ data: readRows(source, accessor), width });
    weights.push(...Array(width).fill(strength));
  }
  const skin = Object.keys(primitive.attributes).filter(name => skinKey.test(name)).map(name => {
    const joints = source.doc.accessors[primitive.attributes[name]];
    const weight = source.doc.accessors[primitive.attributes[name.replace("JOINTS_", "WEIGHTS_")]];
    assert.ok(weight && joints.type === "VEC4" && weight.type === "VEC4"
      && joints.count === count && weight.count === count, "Invalid skin attribute rows");
    return { joints: readRows(source, joints, Uint32Array), weights: readRows(source, weight) };
  });
  if (skin.length) {
    const data = new Float32Array(count * 5);
    for (const pair of skin) for (let i = 0; i < count * 4; i++) {
      if (!pair.weights[i]) continue;
      const start = Math.floor(i / 4) * 5;
      for (let channel = 0; channel < 5; channel++) {
        const mixed = Math.imul(pair.joints[i] + 37 + 11 * channel, 0x9e3779b1) >>> 0;
        data[start + channel] += pair.weights[i] * Math.sin(mixed);
      }
    }
    sets.push({ data, width: 5 });
    weights.push(...Array(5).fill(.15));
  }
  const data = new Float32Array(count * weights.length);
  for (let vertex = 0; vertex < count; vertex++) {
    let start = vertex * weights.length;
    for (const part of sets) {
      data.set(part.data.subarray(vertex * part.width, (vertex + 1) * part.width), start);
      start += part.width;
    }
  }
  return { data, weights };
}

function preserveMorph(source, primitive, count, locks, referenced) {
  const lock = vertex => { if (referenced[vertex]) locks[vertex] = 1; };
  for (const id of (primitive.targets ?? []).flatMap(Object.values)) {
    const accessor = source.doc.accessors[id];
    assert.equal(accessor.count, count, "Morph vertex count differs");
    if (accessor.sparse) for (const vertex of sparseEntries(source, accessor).ids) lock(vertex);
    if (accessor.bufferView === undefined) continue;
    const dense = readRows(source, { ...accessor, sparse: undefined });
    const width = widths[accessor.type];
    for (let i = 0; i < dense.length; i++) if (dense[i] !== 0) lock(Math.floor(i / width));
  }
}

function simplify(source, primitive, regions, tier, indices, count) {
  const position = readRows(source, source.doc.accessors[primitive.attributes.POSITION]);
  const referenced = new Uint8Array(count);
  for (const vertex of indices) referenced[vertex] = 1;
  const locks = new Uint8Array(count);
  preserveMorph(source, primitive, count, locks, referenced);
  const required = new Map();
  let protectedTriangles = 0;
  for (let n = 0; n < indices.length; n += 3) {
    const triangle = indices.subarray(n, n + 3);
    if (!protectedTriangle(triangle, position, regions)) continue;
    const key = triangleKey(...triangle);
    required.set(key, 1 + (required.get(key) ?? 0));
    protectedTriangles++;
    for (const v of triangle) locks[v] = 1;
  }
  const target = Math.max(3, Math.ceil(indices.length / 3 * tier.retainRatio) * 3);
  const attributes = makeAttributes(source, primitive, count);
  const [candidate, error] = MeshoptSimplifier.simplifyWithAttributes(indices, position, 3,
    attributes.data, attributes.weights.length, attributes.weights, locks, target, tier.errorLimit,
    ["LockBorder", "ErrorAbsolute"]);
  const seen = new Uint8Array(count);
  for (let n = 0; n < candidate.length; n += 3) {
    const [a,b,c] = candidate.subarray(n,n+3);
    if (a >= count || b >= count || c >= count || a === b || a === c || b === c) {
      return { reason: "invalid-candidate-triangle", protectedTriangles };
    }
    if (required.size) {
      const key = triangleKey(a, b, c);
      const remaining = required.get(key);
      if (remaining === 1) required.delete(key);
      else if (remaining) required.set(key, remaining - 1);
    }
    seen[a] = seen[b] = seen[c] = 1;
  }
  if (required.size || locks.some((active,v) => active && !seen[v])) {
    return { reason: "candidate-did-not-preserve-protected-vertices-and-triangles", protectedTriangles };
  }
  if (!candidate.length || candidate.length >= indices.length) {
    return { reason: "error-limit-or-mesh-boundaries-prevented-reduction", protectedTriangles };
  }
  return { candidate, error, protectedTriangles };
}

export function prepareGeometry(source, doc, replacements, profile, tier) {
  const references = countReferences(source.doc);
  const changedAccessors = new Set();
  const primitives = [];
  for (const [meshId, mesh] of source.doc.meshes.entries()) {
    for (const [primitiveId, p] of mesh.primitives.entries()) {
      const material = source.doc.materials?.[p.material]?.name;
      const entries = { mesh: mesh.name, primitive: primitiveId, material };
      const index = source.doc.accessors[p.indices];
      const positions = source.doc.accessors[p.attributes.POSITION];
      const before = (index?.count ?? positions?.count ?? 0) / 3;
      function unchanged(reason, protectedTriangles = 0) {
        primitives.push({ ...entries, before, after: before, reason, protectedTriangles });
      }
      if ((p.mode ?? 4) !== 4) { unchanged("non-triangle-mode"); continue; }
      if (profile.regions.some(region => region.fullMaterialNames?.includes(material))) {
        unchanged("protected-material", before); continue;
      }
      if (tier.dropMaterialNames?.includes(material)) {
        let accessorId = p.indices;
        if (accessorId === undefined || references.accessors[accessorId] !== 1) {
          accessorId = doc.accessors.length;
          doc.accessors.push({ componentType: 5123, count: 3, type: "SCALAR" });
          doc.meshes[meshId].primitives[primitiveId].indices = accessorId;
        }
        const outputView = doc.bufferViews.length;
        const payload = new Uint16Array(3);
        doc.bufferViews.push({ buffer: 0, byteLength: payload.byteLength, target: 34963 });
        const accessor = doc.accessors[accessorId];
        delete accessor.byteOffset;
        delete accessor.sparse;
        delete accessor.normalized;
        Object.assign(accessor, { bufferView: outputView, componentType: 5123, count: 3,
          type: "SCALAR", min: [0], max: [0] });
        replacements.set(outputView, { raw: arrayBytes(payload), count: payload.length,
          stride: payload.BYTES_PER_ELEMENT, mode: "INDICES" });
        changedAccessors.add(accessorId);
        primitives.push({ ...entries, before, after: 0, reason: "dropped-by-profile", protectedTriangles: 0 });
        continue;
      }
      const materialRetainRatio = tier.retainRatioByMaterial?.[material];
      const retainRatio = materialRetainRatio ?? tier.retainRatio;
      if (retainRatio >= 1 || (materialRetainRatio === undefined
        && tier.decimateMaterialNames && !tier.decimateMaterialNames.includes(material))) {
        unchanged("retained-by-profile"); continue;
      }
      if (!index || !positions || index.type !== "SCALAR" || !unsigned.has(index.componentType)
        || index.bufferView === undefined || index.sparse || index.normalized
        || source.doc.bufferViews[index.bufferView].byteStride
        || positions.type !== "VEC3" || positions.componentType !== 5126
        || p.extensions?.KHR_draco_mesh_compression
        || references.accessors[p.indices] !== 1) {
        unchanged("unsupported-primitive-storage"); continue;
      }
      const indexView = source.doc.bufferViews[index.bufferView];
      const sharedIndexView = references.views[index.bufferView] !== 1 || (index.byteOffset ?? 0) !== 0;
      if (sharedIndexView && indexView.extensions?.[MESHOPT]) {
        unchanged("unsupported-shared-compressed-index-storage"); continue;
      }
      const indices = readRows(source, index, Uint32Array);
      assert.ok(indices.length % 3 === 0 && indices.every(value => value < positions.count),
        "Malformed indexed triangles");
      const regions = profile.regions.filter(region => (!region.meshNames || region.meshNames.includes(mesh.name))
        && (!region.materialNames || region.materialNames.includes(material)));
      const outcome = simplify(source, p, regions, { ...tier, retainRatio }, indices, positions.count);
      if (!outcome.candidate) { unchanged(outcome.reason, outcome.protectedTriangles); continue; }
      const ids = [...new Set([...Object.values(p.attributes), ...(p.targets ?? []).flatMap(Object.values)])];
      const canCompact = ids.every(id => source.doc.accessors[id].count === positions.count)
        && compactable(source, ids, references);
      const compacted = canCompact ? compact(source, doc, ids, outcome.candidate) : null;
      if (compacted) {
        for (const [id, accessor] of compacted.updated) {
          doc.accessors[id] = accessor;
          changedAccessors.add(id);
        }
        for (const [id, row] of compacted.rows) replacements.set(id,row);
      }
      const idsToWrite = compacted?.output ?? outcome.candidate;
      let min = Infinity;
      let max = -Infinity;
      for (const v of idsToWrite) {
        min = Math.min(min,v);
        max = Math.max(max,v);
      }
      const payload = max <= 65535 ? Uint16Array.from(idsToWrite) : idsToWrite;
      const componentType = payload instanceof Uint16Array ? 5123 : 5125;
      let outputView = index.bufferView;
      if (sharedIndexView) {
        outputView = doc.bufferViews.length;
        doc.bufferViews.push({ buffer: 0, byteLength: payload.byteLength, target: indexView.target });
        doc.accessors[p.indices].bufferView = outputView;
        delete doc.accessors[p.indices].byteOffset;
      }
      Object.assign(doc.accessors[p.indices], { componentType, count: payload.length, min: [min], max: [max] });
      replacements.set(outputView, { raw: arrayBytes(payload), count: payload.length,
        stride: payload.BYTES_PER_ELEMENT, mode: "INDICES" });
      changedAccessors.add(p.indices);
      primitives.push({ ...entries, before, after: payload.length / 3, algorithmError: outcome.error,
        protectedTriangles: outcome.protectedTriangles, sourceVertices: positions.count,
        vertices: compacted?.vertices ?? positions.count, reason: "simplified" });
    }
  }
  return { primitives, changedAccessors };
}
