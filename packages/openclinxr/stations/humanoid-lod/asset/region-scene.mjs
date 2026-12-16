import assert from "node:assert/strict";

const vector = value => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);

export function selectRegion(profile, name) {
  assert.ok(Array.isArray(profile.regions), "Profile must contain regions.");
  assert.equal(profile.regions.filter(item => item.name === name).length, 1, `Choose a uniquely named region: ${name}`);
  const input = profile.regions.find(item => item.name === name);
  const { min, max, feather = [0, 0, 0] } = input;
  assert.ok(vector(min) && vector(max) && vector(feather), "Region bounds and feather must be finite 3-vectors.");
  for (let i = 0; i < 3; i++) {
    assert.ok(min[i] < max[i] && feather[i] >= 0 && 2 * feather[i] <= max[i] - min[i],
      "Region axes must have positive extent and nonoverlapping feather edges.");
  }
  for (const key of ["meshNames", "materialNames", "fullMaterialNames"]) {
    if (input[key] === undefined) continue;
    assert.ok(Array.isArray(input[key]) && input[key].every(n => typeof n === "string" && n.length),
      `${key} must be an array of names.`);
    assert.ok(key !== "meshNames" || input[key].length, "An empty mesh filter selects no meshes.");
    assert.equal(new Set(input[key]).size, input[key].length, `${key} contains duplicates.`);
  }
  return { ...input, feather };
}

export function confirmSharedGraph(source, room) {
  for (const key of ["nodes", "scenes", "scene", "skins", "animations"]) {
    assert.deepEqual(room.doc[key], source.doc[key], `Room and source ${key} differ.`);
  }
  function canonicalMaterials(asset) {
    const image = id => {
      const value = structuredClone(asset.doc.images?.[id]);
      assert.ok(value, "Material texture source is missing");
      delete value.bufferView;
      return value;
    };
    const texture = id => {
      const value = structuredClone(asset.doc.textures?.[id]);
      assert.ok(value, "Material texture is missing");
      if (value.sampler !== undefined) {
        value.sampler = structuredClone(asset.doc.samplers?.[value.sampler]);
        assert.ok(value.sampler, "Material texture sampler is missing");
      }
      function replaceSources(node) {
        if (!node || typeof node !== "object") return;
        for (const [key, child] of Object.entries(node)) {
          if (key === "source" && Number.isInteger(child)) node[key] = image(child);
          else replaceSources(child);
        }
      }
      replaceSources(value);
      return value;
    };
    const materials = structuredClone(asset.doc.materials ?? []);
    function replaceTextures(node) {
      if (!node || typeof node !== "object") return;
      for (const [key, child] of Object.entries(node)) {
        if (key === "index" && Number.isInteger(child) && asset.doc.textures?.[child]) node[key] = texture(child);
        else replaceTextures(child);
      }
    }
    materials.forEach(replaceTextures);
    return materials;
  }
  assert.deepEqual(canonicalMaterials(room), canonicalMaterials(source),
    "Room material bindings differ from the source graph");
  assert.equal(room.doc.meshes.length, source.doc.meshes.length);
  const animatedAccessors = new Set();
  for (const animation of source.doc.animations ?? []) {
    for (const sampler of animation.samplers) {
      animatedAccessors.add(sampler.input);
      animatedAccessors.add(sampler.output);
    }
  }
  for (const skin of source.doc.skins ?? []) {
    if (skin.inverseBindMatrices !== undefined) animatedAccessors.add(skin.inverseBindMatrices);
  }
  for (const i of animatedAccessors) {
    const a = source.accessor(i), b = room.accessor(i);
    assert.deepEqual(a.signature, b.signature);
    assert.ok(a.raw.equals(b.raw), "Room clip or inverse bind bytes differ.");
  }
  return animatedAccessors.size;
}

function corners(asset, primitive) {
  assert.equal(primitive.mode ?? 4, 4, "Regional detail needs triangle primitives.");
  const count = asset.accessor(primitive.attributes.POSITION).count;
  const indices = primitive.indices === undefined ? null : asset.accessor(primitive.indices);
  assert.equal((indices?.count ?? count) % 3, 0);
  return indices ? Uint32Array.from({ length: indices.count }, (_, i) => indices.get(i))
    : Uint32Array.from({ length: count }, (_, i) => i);
}

function overlap(positions, ids, from, { min, max }) {
  for (let axis = 0; axis < 3; axis++) {
    const a = positions.get(ids[from], axis), b = positions.get(ids[from + 1], axis);
    const c = positions.get(ids[from + 2], axis);
    if (Math.min(a, b, c) > max[axis] || Math.max(a, b, c) < min[axis]) return false;
  }
  return true;
}

function select(asset, primitive, box, full) {
  const positions = asset.accessor(primitive.attributes.POSITION);
  assert.deepEqual(positions.signature, ["VEC3", 5126, false], "Region needs float32 local POSITION.");
  const indices = corners(asset, primitive);
  if (full) return indices;
  const selected = new Uint32Array(indices.length);
  let length = 0;
  for (let corner = 0; corner < indices.length; corner += 3) {
    if (!overlap(positions, indices, corner, box)) continue;
    selected[length++] = indices[corner];
    selected[length++] = indices[corner + 1];
    selected[length++] = indices[corner + 2];
  }
  return selected.subarray(0, length);
}

const triangle = (a, b, c) => (a < b && a < c || a === b && a <= c) ? `${a}/${b}/${c}`
  : b <= a && b <= c ? `${b}/${c}/${a}` : `${c}/${a}/${b}`;

function attributeAccessors(asset, primitive) {
  const channels = [primitive.attributes, ...(primitive.targets ?? [])];
  return channels.flatMap(channel => Object.keys(channel).sort().map(key => asset.accessor(channel[key])));
}

function checkSelected(source, room, nativePrimitive, roomPrimitive, nativeIds, reducedIds) {
  assert.equal(reducedIds.length, nativeIds.length, "Room geometry removed or introduced a region triangle.");
  assert.deepEqual(Object.keys(roomPrimitive.attributes).sort(), Object.keys(nativePrimitive.attributes).sort());
  assert.deepEqual(roomPrimitive.targets?.map(target => Object.keys(target).sort()),
    nativePrimitive.targets?.map(target => Object.keys(target).sort()));
  const nativeChannels = attributeAccessors(source, nativePrimitive);
  const roomChannels = attributeAccessors(room, roomPrimitive);
  assert.deepEqual(roomChannels.map(channel => channel.signature), nativeChannels.map(channel => channel.signature));

  // Vertices may be compacted. Map by all original attribute and morph bytes, preserving triangle winding.
  const keys = new Map();
  function keyFor(i, channels, cache) {
    if (cache[i] !== undefined) return cache[i];
    const row = channels.map(channel => channel.key(i)).join("/");
    if (!keys.has(row)) keys.set(row, keys.size);
    cache[i] = keys.get(row);
    return cache[i];
  }
  const counts = new Map();
  for (const [ids, channels, delta] of [[nativeIds, nativeChannels, 1], [reducedIds, roomChannels, -1]]) {
    const cache = [];
    for (let i = 0; i < ids.length; i += 3) {
      const face = triangle(keyFor(ids[i], channels, cache), keyFor(ids[i + 1], channels, cache),
        keyFor(ids[i + 2], channels, cache));
      const n = (counts.get(face) ?? 0) + delta;
      if (n === 0) counts.delete(face);
      else counts.set(face, n);
    }
  }
  assert.equal(counts.size, 0, "Room retained triangle geometry, UV, skin weights or morph bytes differ.");
}

export function inspectRegion(source, room, region) {
  const byMaterial = new Map();
  const meshesFound = new Set(), materialsFound = new Set();
  for (const [mi, mesh] of source.doc.meshes.entries()) {
    const reducedMesh = room.doc.meshes[mi];
    assert.equal(reducedMesh.name, mesh.name);
    assert.deepEqual(reducedMesh.weights, mesh.weights);
    assert.deepEqual(reducedMesh.extras?.targetNames, mesh.extras?.targetNames);
    assert.equal(reducedMesh.primitives.length, mesh.primitives.length);
    const includedMesh = !region.meshNames || region.meshNames.includes(mesh.name);
    if (includedMesh) meshesFound.add(mesh.name);
    for (const [pi, primitive] of mesh.primitives.entries()) {
      const reduced = reducedMesh.primitives[pi];
      assert.equal(reduced.material, primitive.material);
      const material = source.doc.materials?.[primitive.material];
      const name = material?.name;
      const full = region.fullMaterialNames?.includes(name);
      if (!full && (!includedMesh || (region.materialNames && !region.materialNames.includes(name)))) continue;
      assert.ok(!primitive.extensions?.KHR_draco_mesh_compression, "Room region verification does not decode Draco.");
      const selected = select(source, primitive, region, full);
      if (name) materialsFound.add(name);
      if (!selected.length) continue;
      assert.ok(name && source.doc.materials.filter(candidate => candidate.name === name).length === 1,
        "A region material needs a unique nonempty glTF name.");
      const selectedRoom = select(room, reduced, region, full);
      checkSelected(source, room, primitive, reduced, selected, selectedRoom);
      const entry = byMaterial.get(name) ?? { material, full, triangles: 0, selections: [] };
      entry.triangles += selected.length / 3;
      entry.selections.push({ mesh: mesh.name, ids: selected, attributes: primitive.attributes });
      byMaterial.set(name, entry);
    }
  }
  for (const name of region.meshNames ?? []) assert.ok(meshesFound.has(name), `Region mesh missing: ${name}`);
  for (const name of [...(region.fullMaterialNames ?? []), ...(region.materialNames ?? [])]) {
    assert.ok(materialsFound.has(name), `Region material missing: ${name}`);
  }
  assert.ok(byMaterial.size, "Region did not select any source triangles.");
  return byMaterial;
}
