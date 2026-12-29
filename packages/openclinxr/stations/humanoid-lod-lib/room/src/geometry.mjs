import assert from "node:assert/strict";
import { MESHOPT, MeshoptSimplifier, arrayBytes, decodedView } from "@station-humanoid-lod-lib/glb";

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

export function readRows(source, accessor, Result = Float32Array) {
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

export function morphKeepTests(patterns) {
  return (patterns ?? []).map(pattern => {
    if (pattern.startsWith("/") && pattern.endsWith("/") && pattern.length > 2) {
      let regex = null;
      try {
        regex = new RegExp(pattern.slice(1, -1));
      } catch {
        assert.fail("Invalid keepMorphTargetNames regex " + pattern);
      }
      return { regex };
    }
    return { name: pattern };
  });
}

function matchesKeep(tests, name) {
  return tests.some(test => test.regex ? test.regex.test(name) : test.name === name);
}

// Mesh-level morph plan so every primitive of a mesh filters the same named
// targets and mesh.extras.targetNames stays aligned with each primitive.
// Meshes holding a protected primitive are left fully intact.
function planMeshMorphFilter(doc, meshId, tests, isProtected) {
  const mesh = doc.meshes[meshId];
  const names = mesh.extras?.targetNames;
  if (!tests || !names || isProtected(mesh)) return null;
  const kept = names.map((name, index) => matchesKeep(tests, name) ? index : -1).filter(index => index >= 0);
  if (kept.length === names.length) return null;
  mesh.extras.targetNames = kept.map(index => names[index]);
  return { original: names.length, kept };
}

function applyMeshMorphFilter(doc, meshId, primitiveId, plan) {
  if (!plan) return null;
  const primitive = doc.meshes[meshId].primitives[primitiveId];
  const before = primitive.targets?.length ?? 0;
  if (!before || before !== plan.original) return before ? { before, after: before } : null;
  primitive.targets = plan.kept.map(index => primitive.targets[index]);
  return { before, after: primitive.targets.length };
}

function usedAccessorIds(doc) {
  const used = new Set();
  const use = ids => { for (const id of ids) if (id !== undefined) used.add(id); };
  for (const mesh of doc.meshes) for (const primitive of mesh.primitives) {
    use([primitive.indices, ...Object.values(primitive.attributes),
      ...(primitive.targets ?? []).flatMap(Object.values)]);
  }
  for (const animation of doc.animations ?? []) for (const sampler of animation.samplers) {
    use([sampler.input, sampler.output]);
  }
  for (const skin of doc.skins) use([skin.inverseBindMatrices]);
  for (const node of doc.nodes) {
    use(Object.values(node.extensions?.EXT_mesh_gpu_instancing?.attributes ?? {}));
  }
  return used;
}

// Give every kept sparse morph accessor its own new bufferViews holding only
// its slices, so the shared source sparse views prune. Dense-only accessors
// that are untouched keep their source views. Ids stay stable.
function isolateKeptSparseAccessors(source, doc, replacements) {
  const used = usedAccessorIds(doc);
  const sourceViewCount = source.doc.bufferViews.length;
  let isolated = 0;
  for (const id of used) {
    const accessor = doc.accessors[id];
    if (!accessor?.sparse) continue;
    const indicesView = accessor.sparse.indices?.bufferView;
    const valuesView = accessor.sparse.values?.bufferView;
    const denseView = accessor.bufferView;
    if ((indicesView === undefined || indicesView >= sourceViewCount)
      && (valuesView === undefined || valuesView >= sourceViewCount)
      && (denseView === undefined || denseView >= sourceViewCount)) continue;
    const srcAccessor = source.doc.accessors[id] ?? accessor;
    // Isolate the dense base when a sparse morph accessor carries one.
    if (denseView !== undefined && denseView < sourceViewCount && srcAccessor.bufferView !== undefined) {
      const stride = rowBytes(srcAccessor);
      const vertices = Uint32Array.from({ length: accessor.count }, (_, i) => i);
      const raw = copyDenseRows(source, srcAccessor, vertices, stride);
      const viewId = doc.bufferViews.length;
      doc.bufferViews.push({ buffer: 0, byteLength: raw.length, target: 34962 });
      replacements.set(viewId, { raw, count: accessor.count, stride, mode: "ATTRIBUTES" });
      accessor.bufferView = viewId;
      delete accessor.byteOffset;
    }
    const sparseCount = accessor.sparse.count;
    const keys = accessor.sparse.indices;
    const [keyWidth] = component[keys.componentType] ?? [];
    assert.ok(keyWidth && Number.isInteger(sparseCount) && sparseCount > 0, "Invalid sparse index storage");
    const keyBytes = decodedView(source, keys.bufferView);
    const keyOffset = keys.byteOffset ?? 0;
    assert.ok(keyOffset + sparseCount * keyWidth <= keyBytes.length, "Sparse indices exceed view");
    const keyRaw = Buffer.from(keyBytes.subarray(keyOffset, keyOffset + sparseCount * keyWidth));
    const keyViewId = doc.bufferViews.length;
    doc.bufferViews.push({ buffer: 0, byteLength: keyRaw.length, target: 34963 });
    replacements.set(keyViewId, { raw: keyRaw, count: sparseCount, stride: keyWidth, mode: "INDICES" });
    const valueStride = rowBytes(accessor);
    const values = accessor.sparse.values;
    const valueBytes = decodedView(source, values.bufferView);
    const valueOffset = values.byteOffset ?? 0;
    assert.ok(valueOffset + sparseCount * valueStride <= valueBytes.length, "Sparse values exceed view");
    const valueRaw = Buffer.from(valueBytes.subarray(valueOffset, valueOffset + sparseCount * valueStride));
    const valueViewId = doc.bufferViews.length;
    doc.bufferViews.push({ buffer: 0, byteLength: valueRaw.length, target: 34962 });
    replacements.set(valueViewId, { raw: valueRaw, count: sparseCount, stride: valueStride, mode: "ATTRIBUTES" });
    accessor.sparse = {
      count: sparseCount,
      indices: { bufferView: keyViewId, componentType: keys.componentType },
      values: { bufferView: valueViewId },
    };
    isolated++;
  }
  return isolated;
}

// Zero the storage of accessors no primitive, skin, or animation reads so the
// shared sparse morph views they pin are pruned. Ids stay stable.
function releaseUnusedAccessors(doc) {
  const used = usedAccessorIds(doc);
  let released = 0;
  for (const [id, accessor] of doc.accessors.entries()) {
    if (used.has(id)) continue;
    if (accessor.bufferView !== undefined || accessor.sparse) released++;
    delete accessor.bufferView;
    delete accessor.byteOffset;
    delete accessor.sparse;
    delete accessor.min;
    delete accessor.max;
    delete accessor.normalized;
  }
  return released;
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

function hashIndices(indices) {
  let hash = 2166136261;
  for (let i = 0; i < indices.length; i++) hash = Math.imul(hash ^ indices[i], 16777619);
  return (hash >>> 0).toString(16) + ":" + indices.length;
}

// Copy one dense row range out of a possibly interleaved source view.
function copyDenseRows(source, srcAccessor, vertices, stride) {
  const view = source.doc.bufferViews[srcAccessor.bufferView];
  const raw = decodedView(source, srcAccessor.bufferView);
  const start = srcAccessor.byteOffset ?? 0;
  const rowStride = view.byteStride ?? stride;
  const out = Buffer.alloc(vertices.length * stride);
  vertices.forEach((from, to) => raw.copy(out, to * stride, start + from * rowStride, start + from * rowStride + stride));
  return out;
}

// Rewrite one per-vertex accessor into fresh tightly packed views holding only
// the referenced vertices. Dense rows are byte-copied so quantization survives;
// sparse deltas on dropped vertices are removed and sparse keys remapped.
function compactAccessor(source, doc, srcId, vertices, remap, rows) {
  const accessor = structuredClone(doc.accessors[srcId]);
  accessor.count = vertices.length;
  delete accessor.byteOffset;
  const srcAccessor = source.doc.accessors[srcId];
  if (srcAccessor.bufferView !== undefined) {
    const stride = rowBytes(srcAccessor);
    const raw = copyDenseRows(source, srcAccessor, vertices, stride);
    const viewId = doc.bufferViews.length;
    doc.bufferViews.push({ buffer: 0, byteLength: raw.length, target: 34962 });
    rows.set(viewId, { raw, count: vertices.length, stride, mode: "ATTRIBUTES" });
    accessor.bufferView = viewId;
  }
  if (srcAccessor.sparse) {
    const { ids: sourceIds } = sparseEntries(source, srcAccessor);
    const kept = [];
    for (let i = 0; i < sourceIds.length; i++) {
      const mapped = remap.get(sourceIds[i]);
      if (mapped !== undefined) kept.push([mapped, i]);
    }
    if (!kept.length) {
      // No surviving vertex carries a delta: the target is all zeros here.
      delete accessor.sparse;
      return accessor;
    }
    const keys = srcAccessor.sparse.indices;
    const [stride] = component[keys.componentType];
    const keyRaw = Buffer.alloc(kept.length * stride);
    const write = stride === 4 ? "writeUInt32LE" : stride === 2 ? "writeUInt16LE" : "writeUInt8";
    kept.forEach(([mapped], i) => keyRaw[write](mapped, i * stride));
    const keyViewId = doc.bufferViews.length;
    doc.bufferViews.push({ buffer: 0, byteLength: Math.max(keyRaw.length, 1), target: 34963 });
    const values = decodedView(source, srcAccessor.sparse.values.bufferView);
    const valueStride = rowBytes(srcAccessor);
    const valueOffset = srcAccessor.sparse.values.byteOffset ?? 0;
    const valueRaw = Buffer.alloc(kept.length * valueStride);
    kept.forEach(([, entry], i) => values.copy(valueRaw, i * valueStride,
      valueOffset + entry * valueStride, valueOffset + (entry + 1) * valueStride));
    const valueViewId = doc.bufferViews.length;
    doc.bufferViews.push({ buffer: 0, byteLength: Math.max(valueRaw.length, 1), target: 34962 });
    rows.set(keyViewId, { raw: keyRaw, count: kept.length, stride, mode: "INDICES" });
    rows.set(valueViewId, { raw: valueRaw, count: kept.length, stride: valueStride, mode: "ATTRIBUTES" });
    accessor.sparse = {
      count: kept.length,
      indices: { bufferView: keyViewId, componentType: keys.componentType },
      values: { bufferView: valueViewId },
    };
  }
  if (accessor.min || accessor.max) {
    if (accessor.componentType === 5126 && rowBytes(accessor) % 4 === 0) {
      setFloatBounds(accessor, rows.get(accessor.bufferView)?.raw
        ?? Buffer.alloc(vertices.length * rowBytes(accessor)));
    } else {
      delete accessor.min;
      delete accessor.max;
    }
  }
  return accessor;
}

// Compact every per-vertex accessor of one simplified primitive to the vertices
// its new indices reference. Accessors shared with another primitive are
// cloned first; identical duplicate prims reuse the first result via compactCache.
function compactReferenced(source, doc, ids, indices, references, compactCache) {
  const vertices = Uint32Array.from(new Set(indices)).sort();
  const key = ids.join(",") + "|" + hashIndices(indices);
  const cached = compactCache.get(key);
  if (cached) {
    assert.deepEqual(cached.ids, ids, "Compaction cache collision on differing accessors");
    const output = indices.map(value => cached.remap.get(value));
    assert.ok(output.every(value => value !== undefined), "Cached compaction lost a triangle corner");
    return { output, remapped: cached.remapped, reused: true, vertices: vertices.length };
  }
  const remap = new Map();
  vertices.forEach((id, i) => remap.set(id, i));
  const rows = new Map();
  const newIds = [];
  for (const id of ids) {
    let targetId = id;
    if (references.accessors[id] !== 1) {
      targetId = doc.accessors.length;
      doc.accessors.push(structuredClone(doc.accessors[id]));
    }
    doc.accessors[targetId] = compactAccessor(source, doc, id, vertices, remap, rows);
    newIds.push(targetId);
  }
  const output = indices.map(value => remap.get(value));
  assert.ok(output.every((value,i) => vertices[value] === indices[i]), "Compaction changed triangle identity");
  const remapped = new Map(ids.map((id, i) => [id, newIds[i]]));
  compactCache.set(key, { ids: [...ids], remapped, remap });
  return { output, remapped, rows, reused: false, vertices: vertices.length };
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

const LOCK_LOST = "candidate-did-not-preserve-protected-vertices-and-triangles";
const NO_REDUCTION = "error-limit-or-mesh-boundaries-prevented-reduction";

function simplify(source, primitive, regions, tier, indices, count, held) {
  const position = readRows(source, source.doc.accessors[primitive.attributes.POSITION]);
  const referenced = new Uint8Array(count);
  for (const vertex of indices) referenced[vertex] = 1;
  const locks = new Uint8Array(count);
  preserveMorph(source, primitive, count, locks, referenced);
  let heldVertices = 0;
  if (held) {
    assert.equal(held.length, count, "Cloth-contact hold row count differs");
    for (let v = 0; v < count; v++) if (held[v] && referenced[v]) { locks[v] = 1; heldVertices++; }
  }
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
    return { reason: LOCK_LOST, protectedTriangles, heldVertices };
  }
  if (!candidate.length || candidate.length >= indices.length) {
    return { reason: NO_REDUCTION, protectedTriangles, heldVertices };
  }
  return { candidate, error, protectedTriangles, heldVertices };
}

// held: Map "mesh:primitive" -> Uint8Array over the primitive's vertex rows; those vertices are locked
// (cloth-cover.mjs clothContactVertices: skin and garment rows close enough to be pushed through each other).
export function prepareGeometry(source, doc, replacements, profile, tier, held = new Map()) {
  const references = countReferences(source.doc);
  const changedAccessors = new Set();
  const compactCache = new Map();
  const keepTests = tier.keepMorphTargetNames ? morphKeepTests(tier.keepMorphTargetNames) : null;
  const primitives = [];
  for (const [meshId, mesh] of source.doc.meshes.entries()) {
    const meshProtected = mesh.primitives.some(primitive =>
      profile.regions.some(region => region.fullMaterialNames
        ?.includes(source.doc.materials?.[primitive.material]?.name)));
    const morphPlan = planMeshMorphFilter(doc, meshId, keepTests, () => meshProtected);
    for (const [primitiveId, p] of mesh.primitives.entries()) {
      const material = source.doc.materials?.[p.material]?.name;
      const entries = { mesh: mesh.name, primitive: primitiveId, material };
      const index = source.doc.accessors[p.indices];
      const positions = source.doc.accessors[p.attributes.POSITION];
      const before = (index?.count ?? positions?.count ?? 0) / 3;
      const docPrimitive = doc.meshes[meshId].primitives[primitiveId];
      const morphFilter = meshProtected ? null : applyMeshMorphFilter(doc, meshId, primitiveId, morphPlan);
      const morphTargets = morphFilter && morphFilter.after !== morphFilter.before ? { ...morphFilter } : undefined;
      function unchanged(reason, protectedTriangles = 0) {
        primitives.push({ ...entries, before, after: before, reason, protectedTriangles,
          ...(morphTargets ? { morphTargets } : {}) });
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
        primitives.push({ ...entries, before, after: 0, reason: "dropped-by-profile", protectedTriangles: 0,
          ...(morphTargets ? { morphTargets } : {}) });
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
      // With only the kept morph vertices locked, simplification can strip every triangle from one of them and the
      // primitive falls back to source geometry. Retry with every source morph vertex locked, as approach does:
      // Robert Hayes's room skin otherwise kept 8,345 triangles where approach kept 4,089, and room outranked approach.
      const hold = held.get(`${meshId}:${primitiveId}`);
      let outcome = simplify(source, docPrimitive, regions, { ...tier, retainRatio }, indices, positions.count, hold);
      let lockedSourceMorphs = false;
      if (outcome.reason === LOCK_LOST && docPrimitive.targets?.length !== p.targets?.length) {
        outcome = simplify(source, p, regions, { ...tier, retainRatio }, indices, positions.count, hold);
        lockedSourceMorphs = true;
      }
      // A primitive whose rows are all held cannot reduce, but it still reads a shared accessor sized for the whole
      // body; compacting it to the rows it references keeps that accessor out of the tier (Maria's room tier grew from
      // 9.4 MB to 13.0 MB when four held skin patches kept the 40,838-row body accessor alive).
      let compactedOnly = false;
      if (!outcome.candidate && outcome.reason === NO_REDUCTION && outcome.heldVertices
        && tier.compactVertices !== false && new Set(indices).size < positions.count) {
        outcome = { ...outcome, candidate: indices, error: 0 };
        compactedOnly = true;
      }
      if (!outcome.candidate) { unchanged(outcome.reason, outcome.protectedTriangles); continue; }
      const ids = [...new Set([...Object.values(docPrimitive.attributes),
        ...(docPrimitive.targets ?? []).flatMap(Object.values)])];
      const countsMatch = ids.every(id => source.doc.accessors[id].count === positions.count);
      // compactVertices: false keeps shared source accessors; compaction clones them per primitive, which grows a
      // tier that keeps every morph target (Kevin's approach tier: 26.8 MB -> 37.7 MB).
      const compacted = countsMatch && tier.compactVertices !== false
        ? compactReferenced(source, doc, ids, outcome.candidate, references, compactCache)
        : null;
      if (compacted) {
        for (const id of compacted.remapped.values()) changedAccessors.add(id);
        if (!compacted.reused) for (const [id, row] of compacted.rows) replacements.set(id, row);
        for (const [key, id] of Object.entries(docPrimitive.attributes)) {
          docPrimitive.attributes[key] = compacted.remapped.get(id);
        }
        for (const target of docPrimitive.targets ?? []) {
          for (const [key, id] of Object.entries(target)) target[key] = compacted.remapped.get(id);
        }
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
        vertices: compacted?.vertices ?? positions.count, reason: compactedOnly ? "held-and-compacted" : "simplified",
        ...(outcome.heldVertices ? { clothHeldVertices: outcome.heldVertices } : {}),
        ...(lockedSourceMorphs ? { lockedSourceMorphs } : {}),
        ...(morphTargets ? { morphTargets } : {}) });
    }
  }
  const isolatedSparseAccessors = isolateKeptSparseAccessors(source, doc, replacements);
  for (const id of usedAccessorIds(doc)) {
    if (doc.accessors[id]?.sparse) changedAccessors.add(id);
  }
  void isolatedSparseAccessors;
  const releasedMorphAccessors = releaseUnusedAccessors(doc);
  return { primitives, changedAccessors, releasedMorphAccessors };
}
