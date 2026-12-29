import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// The CLI wiring test for room/cast-profile.mjs (the script this package
// owns); the pure-helper tests live with the helpers in
// @station-humanoid-lod-lib/cast-profile.

const here = dirname(fileURLToPath(import.meta.url));

// Synthetic cast GLB document (JSON chunk only; the profile builder never reads the BIN chunk).
// Materials: 0 skin (images 0,1,2 incl. skin-shade extension normal), 1 eyes (3), 2 teeth (4),
// 3 tongue (5), 4 eyebrow (6), 5 eyelash (7), 6 hair (8), 7 shirt (9,10), 8 prop (11), 9 facial (12).
function castDoc() {
  const names = [
    "mpfb_skin_peds_example",
    "mat_makeclothes_library_eyes_peds_example",
    "mat_openclinxr_fitted_teeth_mpfb_peds_example_mesh",
    "mat_openclinxr_fitted_tongue_mpfb_peds_example_mesh",
    "openclinxr_fitted_eyebrow_mindfront_eyebrows_05_mpfb_peds_example_mat",
    "openclinxr_fitted_eyelash_mindfront_eyelashes_01_mpfb_peds_example_mat",
    "mat_hair_short_example",
    "mat_makeclothes_scrub_shirt_peds_example",
    "mat_prop_stethoscope_example",
    "facial_detail_peds_example",
  ];
  const bounds = [
    [[-0.3, 0, -0.2], [0.3, 1.8, 0.25]],
    [[-0.09, 1.62, 0.06], [0.09, 1.7, 0.1]],
    [[-0.04, 1.5, 0.05], [0.04, 1.56, 0.09]],
    [[-0.03, 1.48, 0.02], [0.03, 1.53, 0.07]],
    [[-0.1, 1.68, 0.07], [0.1, 1.72, 0.1]],
    [[-0.1, 1.66, 0.08], [0.1, 1.7, 0.11]],
    [[-0.12, 1.66, -0.12], [0.12, 1.84, 0.12]],
    [[-0.25, 0.9, -0.15], [0.25, 1.45, 0.18]],
    [[-0.3, 0.8, 0.2], [-0.2, 1.0, 0.3]],
    [[-0.08, 1.6, 0.06], [0.08, 1.68, 0.09]],
  ];
  const tex = (index) => ({ index });
  const materials = [
    { name: names[0], pbrMetallicRoughness: { baseColorTexture: tex(0), normalTexture: tex(1) },
      extensions: { OPENCLINXR_skin_shade: { detailNormalTexture: tex(2) } } },
    { name: names[1], pbrMetallicRoughness: { baseColorTexture: tex(3) } },
    { name: names[2], pbrMetallicRoughness: { baseColorTexture: tex(4) } },
    { name: names[3], pbrMetallicRoughness: { baseColorTexture: tex(5) } },
    { name: names[4], pbrMetallicRoughness: { baseColorTexture: tex(6) } },
    { name: names[5], alphaMode: "MASK", pbrMetallicRoughness: { baseColorTexture: tex(7) } },
    { name: names[6], pbrMetallicRoughness: { baseColorTexture: tex(8) } },
    { name: names[7], pbrMetallicRoughness: { baseColorTexture: tex(9), normalTexture: tex(10) } },
    { name: names[8], pbrMetallicRoughness: { baseColorTexture: tex(11) } },
    { name: names[9], pbrMetallicRoughness: { baseColorTexture: tex(12) } },
  ];
  const imageNames = ["skin_color", "skin_normal", "skin_detail", "eye_color", "teeth_color",
    "tongue_color", "brow_color", "lash_color", "hair_color", "shirt_color", "shirt_normal",
    "prop_color", "facial_color"];
  return {
    asset: { version: "2.0" },
    materials,
    textures: imageNames.map((_, source) => ({ source })),
    images: imageNames.map((name, bufferView) => ({ name, mimeType: "image/png", bufferView })),
    accessors: bounds.map(([min, max]) => ({
      bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min, max,
    })),
    meshes: [{ name: "actor", primitives: names.map((_, material) => ({
      attributes: { POSITION: material }, material,
    })) }],
  };
}

// Mirror of the region validators in build.mjs (station) and room/build.mjs normalizeProfile.
function assertValidRegion(region, doc) {
  assert.match(region.name, /^[a-z][a-z0-9-]{0,63}$/);
  for (const vector of [region.min, region.max]) {
    assert.equal(vector.length, 3);
    assert.ok(vector.every(Number.isFinite));
  }
  assert.ok(region.min.every((value, c) => value < region.max[c]), "min must be below max on every axis");
  if (region.feather !== undefined) {
    assert.equal(region.feather.length, 3);
    assert.ok(region.feather.every((size, c) => size >= 0 && size * 2 <= region.max[c] - region.min[c]),
      "feather must fit inside the box");
  }
  const materialNames = new Set((doc.materials ?? []).map((m) => m.name));
  for (const field of ["materialNames", "fullMaterialNames"]) {
    if (region[field] === undefined) continue;
    assert.ok(Array.isArray(region[field]) && region[field].length, `${field} must be non-empty when present`);
    assert.equal(new Set(region[field]).size, region[field].length, `${field} must be unique`);
    for (const name of region[field]) assert.ok(materialNames.has(name), `${field} ${name} must exist in the GLB`);
  }
}

function glbBytes(doc) {
  const json = Buffer.from(JSON.stringify(doc));
  const jsonLength = json.length + (4 - (json.length % 4)) % 4;
  const bytes = Buffer.alloc(20 + jsonLength + 8);
  bytes.write("glTF", 0, "ascii");
  bytes.writeUInt32LE(2, 4);
  bytes.writeUInt32LE(bytes.length, 8);
  bytes.writeUInt32LE(jsonLength, 12);
  bytes.write("JSON", 16, "ascii");
  bytes.fill(32, 20, 20 + jsonLength);
  json.copy(bytes, 20);
  bytes.writeUInt32LE(0, 20 + jsonLength);
  bytes.write("BIN\0", 24 + jsonLength, "ascii");
  return bytes;
}

test("CLI writes the default profile and the opt-in selective + face-region profile", () => {
  const work = mkdtempSync(join(tmpdir(), "cast-profile-"));
  try {
    const source = join(work, "actor.glb");
    writeFileSync(source, glbBytes(castDoc()));
    const cli = join(here, "cast-profile.mjs");

    const defaultOut = join(work, "default.json");
    execFileSync(process.execPath, [cli, source, defaultOut], { encoding: "utf8" });
    const defaultProfile = JSON.parse(readFileSync(defaultOut, "utf8"));
    assert.equal(defaultProfile.tiers.room.textureMax, 0);
    assert.equal(defaultProfile.tiers.approach.textureMax, 0);
    assert.deepEqual(defaultProfile.regions, []);
    assert.equal(defaultProfile.clothContact.stem, "actor");

    const selectiveOut = join(work, "selective.json");
    execFileSync(process.execPath, [cli, source, selectiveOut,
      "--selective-room-texture-cap", "512", "--selective-approach-texture-cap", "1024", "--face-region"],
      { encoding: "utf8" });
    const selective = JSON.parse(readFileSync(selectiveOut, "utf8"));
    assert.equal(selective.tiers.room.textureMax, 512);
    assert.equal(selective.tiers.approach.textureMax, 1024);
    assert.deepEqual(selective.tiers.room.textureKeepImageIndices, [0, 1, 2, 3, 4, 5, 6, 7, 12]);
    assert.equal(selective.regions[0].name, "face");
    assertValidRegion(selective.regions[0], castDoc());
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
