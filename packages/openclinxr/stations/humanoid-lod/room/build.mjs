import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { glbFromBytes, serialize, verifyRepack } from "./glb.mjs";
import { prepareGeometry } from "./geometry.mjs";
import { prepareTextures } from "./textures.mjs";

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const defaults = {
  room: { textureMax: 512, retainRatio: 1, errorLimit: .001 },
  approach: { textureMax: 2048, retainRatio: 1, errorLimit: .00045 },
};

function triangleCount(doc) {
  let sum = 0;
  for (const mesh of doc.meshes) for (const p of mesh.primitives) {
    const count = doc.accessors[p.indices ?? p.attributes.POSITION]?.count ?? 0;
    const mode = p.mode ?? 4;
    if (mode === 4) sum += count / 3;
    else if (mode === 5 || mode === 6) sum += Math.max(0, count - 2);
  }
  assert.ok(Number.isInteger(sum), "Triangle count must be integral");
  return sum;
}

function normalizeProfile(input, source) {
  assert.ok(input && typeof input === "object" && !Array.isArray(input), "Expected a room profile object");
  const materialNames = new Set(source.doc.materials?.map(x => x.name));
  const meshNames = new Set(source.doc.meshes.map(x => x.name));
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
    assert.ok(Number.isFinite(tier.errorLimit) && tier.errorLimit > 0, "Invalid errorLimit");
    assert.ok(tier.textureKeepImageIndices === undefined || Array.isArray(tier.textureKeepImageIndices)
      && tier.textureKeepImageIndices.every(i => Number.isInteger(i) && source.doc.images?.[i]), "Invalid retained image indices");
    names(tier.decimateMaterialNames, materialNames);
    tiers[id] = tier;
  }
  return { regions, tiers };
}

function logicalGraph(doc) {
  const copy = structuredClone(doc);
  delete copy.bufferViews;
  delete copy.buffers;
  return copy;
}

export async function makeRoomTier(sourceBytes, source, profile, tier) {
  const doc = structuredClone(source.doc);
  const geometryViews = new Map();
  const textureViews = new Map();
  const { primitives, changedAccessors } = prepareGeometry(source, doc, geometryViews, profile, tier);
  const images = await prepareTextures(source, textureViews, tier);
  const replacements = new Map([...geometryViews, ...textureViews]);
  let bytes = replacements.size ? serialize(source, doc, replacements) : sourceBytes;
  let mode = geometryViews.size ? textureViews.size ? "geometry-and-textures" : "geometry-only"
    : textureViews.size ? "texture-only" : "source";
  if (bytes.length >= sourceBytes.length && geometryViews.size && textureViews.size) {
    bytes = serialize(source, structuredClone(source.doc), textureViews);
    mode = "texture-only";
  }
  if (bytes.length >= sourceBytes.length) {
    bytes = sourceBytes;
    mode = "source";
  }
  const usesGeometry = mode === "geometry-and-textures" || mode === "geometry-only";
  const usesTextures = mode === "geometry-and-textures" || mode === "texture-only";
  const actualReplacements = usesGeometry && usesTextures ? replacements : usesGeometry ? geometryViews : textureViews;
  const built = bytes === sourceBytes ? source : glbFromBytes(bytes);
  if (built !== source) verifyRepack(source, built, actualReplacements);
  const actualGraph = logicalGraph(built.doc);
  if (usesGeometry) {
    for (const id of changedAccessors) actualGraph.accessors[id] = source.doc.accessors[id];
  }
  assert.deepEqual(actualGraph, logicalGraph(source.doc), "The room build changed the actor's logical graph");
  return { bytes, mode, triangles: triangleCount(built.doc), images, primitives,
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
      triangles: triangleCount(gltf.doc), skins: gltf.doc.skins.length,
      animations: (gltf.doc.animations ?? []).map(a => ({ name: a.name, channels: a.channels.length })) },
    profile: normalized,
    tiers: {},
  };
  const outputs = new Map();
  for (const [id, config] of Object.entries(normalized.tiers)) {
    const { bytes, ...details } = await makeRoomTier(sourceBytes, gltf, normalized, config);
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
