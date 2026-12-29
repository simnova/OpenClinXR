import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { glbFromBytes } from "@station-humanoid-lod-lib/glb";
import { POKE_PROBE_M, castPoses, clothContactVertices } from "./cloth-cover.mjs";
import { makeRoomTier, triangleCount } from "@station-humanoid-lod-lib/room";

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
async function publish(path, bytes) {
  const temp = path + "." + process.pid + ".partial";
  await writeFile(temp, bytes, { flag: "wx" });
  await rename(temp, path);
}
const defaults = {
  room: { textureMax: 512, retainRatio: 1, errorLimit: .001 },
  approach: { textureMax: 2048, retainRatio: 1, errorLimit: .00045 },
};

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
