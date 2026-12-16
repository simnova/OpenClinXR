import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { decodedView, glbFromBytes, pruneUnusedResources, serialize, verifyRepack } from "./glb.mjs";
import { POKE_PROBE_M, castPoses, clothContactVertices } from "./cloth-cover.mjs";
import { prepareGeometry } from "./geometry.mjs";
import { prepareTextures } from "./textures.mjs";

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const defaults = {
  room: { textureMax: 512, retainRatio: 1, errorLimit: .001 },
  approach: { textureMax: 2048, retainRatio: 1, errorLimit: .00045 },
};

function indexValues(gltf, accessor) {
  const bytes = decodedView(gltf, accessor.bufferView);
  const offset = accessor.byteOffset ?? 0;
  const types = { 5121: [1, "getUint8"], 5123: [2, "getUint16"], 5125: [4, "getUint32"] };
  const [size, method] = types[accessor.componentType] ?? [];
  assert.ok(size && offset + accessor.count * size <= bytes.length, "Invalid index accessor storage");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return Array.from({ length: accessor.count }, (_, id) => view[method](offset + id * size, true));
}

function triangleCount(gltf) {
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

function normalizeProfile(input, source) {
  assert.ok(input && typeof input === "object" && !Array.isArray(input), "Expected a room profile object");
  const materialNames = new Set(source.doc.materials?.map(x => x.name));
  const meshNames = new Set(source.doc.meshes.map(x => x.name));
  const allTargetNames = new Set(source.doc.meshes.flatMap(mesh => mesh.extras?.targetNames ?? []));
  function names(values, sourceNames) {
    assert.ok(values === undefined || Array.isArray(values)
      && values.every(x => typeof x === "string" && x && sourceNames.has(x)), "Unknown mesh or material selector");
  }
  const regions = input.regions ?? [];
  assert.ok(Array.isArray(regions), "Profile regions must be an array");
  const regionNames = new Set();
  for (const region of regions) {
    const { name, min, max } = region;
    assert.ok(typeof name === "string" && name && !regionNames.has(name), "Profile region names must be unique");
    regionNames.add(name);
    assert.ok([min,max].every(v => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite))
      && min.every((v,i) => v < max[i]), "Invalid protected rest-position box");
    names(region.meshNames, meshNames);
    names(region.materialNames, materialNames);
    names(region.fullMaterialNames, materialNames);
  }
  const clothContact = input.clothContact;
  assert.ok(clothContact === undefined || clothContact && typeof clothContact === "object"
    && typeof clothContact.stem === "string" && clothContact.stem
    && (clothContact.holdM === undefined || Number.isFinite(clothContact.holdM) && clothContact.holdM > 0),
  "Invalid clothContact");
  const tiers = {};
  for (const [id, defaultsForTier] of Object.entries(defaults)) {
    const supplied = input.tiers?.[id];
    assert.ok(supplied === undefined || supplied && typeof supplied === "object" && !Array.isArray(supplied),
      "Tier overrides must be objects");
    const tier = { ...defaultsForTier, ...supplied };
    const validCap = cap => Number.isInteger(cap) && cap >= 0 && cap <= 16384;
    assert.ok(validCap(tier.textureMax), "Invalid texture cap");
    if (tier.textureMaxByImage !== undefined) {
      const overrides = tier.textureMaxByImage;
      assert.ok(overrides && typeof overrides === "object" && !Array.isArray(overrides)
        && Object.entries(overrides).every(([id, cap]) => /^(0|[1-9]\d*)$/.test(id)
          && source.doc.images?.[Number(id)] && validCap(cap)), "Invalid per-image texture cap");
    }
    assert.ok(Number.isFinite(tier.retainRatio) && tier.retainRatio > 0 && tier.retainRatio <= 1, "Invalid retainRatio");
    if (tier.retainRatioByMaterial !== undefined) {
      assert.ok(tier.retainRatioByMaterial && typeof tier.retainRatioByMaterial === "object"
        && !Array.isArray(tier.retainRatioByMaterial)
        && Object.entries(tier.retainRatioByMaterial).every(([name, ratio]) => materialNames.has(name)
          && Number.isFinite(ratio) && ratio > 0 && ratio <= 1), "Invalid per-material retainRatio");
    }
    assert.ok(Number.isFinite(tier.errorLimit) && tier.errorLimit > 0, "Invalid errorLimit");
    assert.ok(tier.compactVertices === undefined || typeof tier.compactVertices === "boolean", "Invalid compactVertices");
    assert.ok(tier.textureKeepImageIndices === undefined || Array.isArray(tier.textureKeepImageIndices)
      && tier.textureKeepImageIndices.every(i => Number.isInteger(i) && source.doc.images?.[i]), "Invalid retained image indices");
    names(tier.decimateMaterialNames, materialNames);
    names(tier.dropMaterialNames, materialNames);
    if (tier.keepMorphTargetNames !== undefined) {
      assert.ok(Array.isArray(tier.keepMorphTargetNames)
        && tier.keepMorphTargetNames.every(entry => typeof entry === "string" && entry.length),
        "Invalid keepMorphTargetNames");
      for (const entry of tier.keepMorphTargetNames) {
        if (entry.startsWith("/") && entry.endsWith("/") && entry.length > 2) {
          try { new RegExp(entry.slice(1, -1)); }
          catch { assert.fail("Invalid keepMorphTargetNames regex " + entry); }
        } else {
          assert.ok(allTargetNames.has(entry), "Unknown morph target name " + entry);
        }
      }
    }
    tiers[id] = tier;
  }
  return { regions, tiers, ...(clothContact ? { clothContact } : {}) };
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
  if (!hasRequiredDrop && bytes.length >= sourceBytes.length && geometryViews.size && textureViews.size) {
    const textureDoc = structuredClone(source.doc);
    pruned = pruneUnusedResources(source, textureDoc, textureViews);
    bytes = serialize(source, textureDoc, pruned.replacements, pruned.sourceViewIds);
    selectedDoc = textureDoc;
    mode = "texture-only";
  }
  if (!hasRequiredDrop && bytes.length >= sourceBytes.length) {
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

async function publish(path, bytes) {
  const temp = path + "." + process.pid + ".partial";
  await writeFile(temp, bytes, { flag: "wx" });
  await rename(temp, path);
}

export async function buildRoom({ source, profile, output }) {
  const sourcePath = resolve(source);
  const outputDir = resolve(output);
  assert.ok(!["room.glb", "approach.glb", "room-receipt.json"].some(name => join(outputDir, name) === sourcePath),
    "Output must preserve the original source");
  const sourceBytes = await readFile(sourcePath);
  const gltf = glbFromBytes(sourceBytes);
  const normalized = normalizeProfile(profile ? JSON.parse(await readFile(profile, "utf8")) : {}, gltf);
  const receipt = {
    source: { file: sourcePath, sha256: sha256(sourceBytes), bytes: sourceBytes.length,
      triangles: triangleCount(gltf), skins: gltf.doc.skins.length,
      animations: (gltf.doc.animations ?? []).map(a => ({ name: a.name, channels: a.channels.length })) },
    profile: normalized,
    tiers: {},
  };
  const outputs = new Map();
  // clothContact: hold skin and garment vertices that sit within holdM of each other in any runtime pose. Default: the
  // depth countBodyThroughCloth probes plus twice the largest tier errorLimit, the most two simplified layers can close
  // a gap. At the probe depth alone, Robert Hayes's approach gown still reached three more shoulder triangles than full.
  let held;
  if (normalized.clothContact) {
    const holdM = normalized.clothContact.holdM
      ?? POKE_PROBE_M + 2 * Math.max(...Object.values(normalized.tiers).map(t => t.errorLimit));
    const poses = castPoses(gltf, normalized.clothContact.stem);
    held = clothContactVertices(gltf, poses, holdM);
    receipt.clothContact = { stem: normalized.clothContact.stem, holdM, poses: poses.map(p => p.name),
      heldVertices: [...held.values()].reduce((sum, rows) => sum + rows.reduce((a, b) => a + b, 0), 0) };
  }
  for (const [id, config] of Object.entries(normalized.tiers)) {
    const { bytes, ...details } = await makeRoomTier(sourceBytes, gltf, normalized, config, held);
    const file = id + ".glb";
    outputs.set(file, bytes);
    receipt.tiers[id] = { file, sha256: sha256(bytes), bytes: bytes.length, ...details };
  }
  receipt.distinctTiers = receipt.tiers.room.sha256 !== receipt.tiers.approach.sha256;
  await mkdir(outputDir, { recursive: true });
  for (const [file, bytes] of outputs) await publish(join(outputDir,file), bytes);
  await publish(join(outputDir,"room-receipt.json"), JSON.stringify(receipt,null,2) + "\n");
  return receipt;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const { values } = parseArgs({ options: {
    source: { type: "string" }, profile: { type: "string" }, output: { type: "string" },
  } });
  assert.ok(values.source && values.output,
    "Usage: node build.mjs --source actor.glb [--profile profile.json] --output path");
  const result = await buildRoom(values);
  console.log(JSON.stringify(Object.fromEntries(Object.entries(result.tiers).map(([id,tier]) => {
    const { file, bytes, triangles, mode, sha256: hash } = tier;
    return [id, { file, bytes, triangles, mode, sha256: hash }];
  })), null, 2));
}
