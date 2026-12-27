import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  buildCastProfile,
  buildFaceRegion,
  classifyMaterialName,
  normalizeSelectiveTextureCap,
  parseCastProfileArgs,
  protectedTextureImageIndices,
} from "./cast-profile-lib.mjs";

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

function skinOnlyDoc() {
  return {
    asset: { version: "2.0" },
    materials: [
      { name: "mpfb_skin_peds_example", pbrMetallicRoughness: {
        baseColorTexture: { index: 0 }, normalTexture: { index: 1 } },
        extensions: { OPENCLINXR_skin_shade: { detailNormalTexture: { index: 2 } } } },
      { name: "mat_makeclothes_scrub_shirt_peds_example", pbrMetallicRoughness: {
        baseColorTexture: { index: 3 }, normalTexture: { index: 4 } } },
    ],
    textures: [{ source: 0 }, { source: 1 }, { source: 2 }, { source: 3 }, { source: 4 }],
    images: ["skin_color", "skin_normal", "skin_detail", "shirt_color", "shirt_normal"]
      .map((name, bufferView) => ({ name, mimeType: "image/png", bufferView })),
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: "VEC3",
        min: [-0.3, 0, -0.2], max: [0.3, 1.8, 0.25] },
      { bufferView: 0, componentType: 5126, count: 3, type: "VEC3",
        min: [-0.25, 0.9, -0.15], max: [0.25, 1.45, 0.18] },
    ],
    meshes: [{ name: "actor", primitives: [
      { attributes: { POSITION: 0 }, material: 0 },
      { attributes: { POSITION: 1 }, material: 1 },
    ] }],
  };
}

function garmentOnlyDoc() {
  return {
    asset: { version: "2.0" },
    materials: [
      { name: "mat_hair_short_example", pbrMetallicRoughness: { baseColorTexture: { index: 0 } } },
      { name: "mat_makeclothes_scrub_shirt_peds_example", pbrMetallicRoughness: { baseColorTexture: { index: 1 } } },
    ],
    textures: [{ source: 0 }, { source: 1 }],
    images: ["hair_color", "shirt_color"].map((name, bufferView) => ({
      name, mimeType: "image/png", bufferView,
    })),
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: "VEC3",
        min: [-0.12, 1.66, -0.12], max: [0.12, 1.84, 0.12] },
      { bufferView: 0, componentType: 5126, count: 3, type: "VEC3",
        min: [-0.25, 0.9, -0.15], max: [0.25, 1.45, 0.18] },
    ],
    meshes: [{ name: "actor", primitives: [
      { attributes: { POSITION: 0 }, material: 0 },
      { attributes: { POSITION: 1 }, material: 1 },
    ] }],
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

test("default profile keeps the OpenCloudXR Mac path: textureMax 0 and no regions", () => {
  const doc = castDoc();
  const profile = buildCastProfile(doc, { stem: "mpfb-peds-nurse-kevin" });
  assert.deepEqual(profile.regions, []);
  assert.equal(profile.clothContact.stem, "mpfb-peds-nurse-kevin");
  for (const tier of [profile.tiers.room, profile.tiers.approach]) {
    assert.equal(tier.textureMax, 0);
    assert.ok(!("textureKeepImageIndices" in tier), "default tiers carry no texture keep list");
  }
  // Legacy geometry tiering is unchanged.
  assert.equal(profile.tiers.room.retainRatio, 0.15);
  assert.equal(profile.tiers.approach.retainRatio, 0.2);
  assert.equal(profile.tiers.approach.compactVertices, false);
  assert.deepEqual(profile.tiers.room.keepMorphTargetNames,
    ["mouth-open", "eye-left-closure", "eye-right-closure", "eye-left-slit", "eye-right-slit"]);
  assert.deepEqual(profile.tiers.room.dropMaterialNames,
    ["openclinxr_fitted_eyelash_mindfront_eyelashes_01_mpfb_peds_example_mat"]);
  assert.ok(!("dropMaterialNames" in profile.tiers.approach));
  const names = doc.materials.map((m) => m.name);
  for (const neverDecimated of [names[1], names[2], names[3]]) {
    assert.ok(!profile.tiers.room.decimateMaterialNames.includes(neverDecimated), neverDecimated);
  }
  for (const decimated of [names[0], names[6], names[7], names[8]]) {
    assert.ok(profile.tiers.room.decimateMaterialNames.includes(decimated), decimated);
  }
  assert.equal(profile.tiers.room.retainRatioByMaterial[names[6]], 0.6);
  assert.equal(profile.tiers.approach.retainRatioByMaterial[names[6]], 0.8);
  assert.equal(profile.tiers.room.retainRatioByMaterial[names[4]], 1);
  assert.equal(profile.tiers.approach.retainRatioByMaterial[names[4]], 1);
});

test("selective caps keep every skin/face/eye/brow/lash/teeth/tongue image and cap only garments", () => {
  const doc = castDoc();
  const profile = buildCastProfile(doc, {
    stem: "x", selectiveTextureCap: { room: 512, approach: 1024 },
  });
  assert.equal(profile.tiers.room.textureMax, 512);
  assert.equal(profile.tiers.approach.textureMax, 1024);
  // skin color/normal/detail-normal (extension), eyes, teeth, tongue, brow, lash, facial.
  const expectedKeep = [0, 1, 2, 3, 4, 5, 6, 7, 12];
  assert.deepEqual(profile.tiers.room.textureKeepImageIndices, expectedKeep);
  assert.deepEqual(profile.tiers.approach.textureKeepImageIndices, expectedKeep);
  // Hair, shirt and prop images are the only ones a selective cap may reduce.
  for (const capped of [8, 9, 10, 11]) {
    assert.ok(!expectedKeep.includes(capped), `image ${capped} must stay capped`);
  }
  assert.deepEqual(protectedTextureImageIndices(doc), expectedKeep);
});

test("selective cap accepts one value for both tiers and per-tier overrides", () => {
  const doc = castDoc();
  const both = buildCastProfile(doc, { stem: "x", selectiveTextureCap: 512 });
  assert.equal(both.tiers.room.textureMax, 512);
  assert.equal(both.tiers.approach.textureMax, 512);

  const roomOnly = buildCastProfile(doc, { stem: "x", selectiveTextureCap: { room: 256 } });
  assert.equal(roomOnly.tiers.room.textureMax, 256);
  assert.equal(roomOnly.tiers.approach.textureMax, 0);
  assert.ok(!("textureKeepImageIndices" in roomOnly.tiers.approach));

  const zeroIsNoCap = buildCastProfile(doc, { stem: "x", selectiveTextureCap: 0 });
  assert.equal(zeroIsNoCap.tiers.room.textureMax, 0);
  assert.ok(!("textureKeepImageIndices" in zeroIsNoCap.tiers.room));
});

test("an image shared between skin and a garment stays protected", () => {
  const doc = castDoc();
  doc.materials[7].pbrMetallicRoughness.baseColorTexture = { index: 0 };
  const keep = protectedTextureImageIndices(doc);
  assert.ok(keep.includes(0), "shared skin base color must be kept");
  assert.ok(!keep.includes(10), "shirt normal stays capped");
  assert.ok(!keep.includes(9), "now-unreferenced shirt color is not kept");
});

test("selective caps validate their range", () => {
  for (const bad of [-1, 1.5, 16385, Number.NaN, "512"]) {
    assert.throws(() => normalizeSelectiveTextureCap(bad), /Invalid selective texture cap/);
  }
  assert.deepEqual(normalizeSelectiveTextureCap(512), { room: 512, approach: 512 });
  assert.deepEqual(normalizeSelectiveTextureCap({ room: 512 }), { room: 512, approach: null });
  assert.deepEqual(normalizeSelectiveTextureCap(null), { room: null, approach: null });
  assert.throws(() => buildCastProfile(castDoc(), { stem: "x", selectiveTextureCap: { room: 99999 } }),
    /Invalid selective texture cap/);
});

test("face region mode derives a valid face region from the GLB head materials", () => {
  const doc = castDoc();
  const region = buildFaceRegion(doc);
  assert.ok(region, "expected a face region");
  assertValidRegion(region, doc);
  assert.equal(region.name, "face");
  assert.deepEqual(region.materialNames, ["mpfb_skin_peds_example", "facial_detail_peds_example"]);
  assert.deepEqual(new Set(region.fullMaterialNames), new Set([
    "mat_makeclothes_library_eyes_peds_example",
    "mat_openclinxr_fitted_teeth_mpfb_peds_example_mesh",
    "mat_openclinxr_fitted_tongue_mpfb_peds_example_mesh",
    "openclinxr_fitted_eyebrow_mindfront_eyebrows_05_mpfb_peds_example_mat",
    "openclinxr_fitted_eyelash_mindfront_eyelashes_01_mpfb_peds_example_mat",
  ]));
  // The box contains the union of the full-detail primitive bounds.
  const fullMin = [-0.1, 1.48, 0.02];
  const fullMax = [0.1, 1.72, 0.11];
  assert.ok(region.min.every((value, c) => value <= fullMin[c]), "min inside full-detail bounds");
  assert.ok(region.max.every((value, c) => value >= fullMax[c]), "max inside full-detail bounds");
  // And it stays inside the whole-body skin bounds.
  assert.ok(region.min.every((value, c) => value >= [-0.3, 0, -0.2][c]));
  assert.ok(region.max.every((value, c) => value <= [0.3, 1.8, 0.25][c]));

  const profile = buildCastProfile(doc, { stem: "x", faceRegion: true });
  assert.deepEqual(profile.regions, [region]);
  // Selective caps remain available alongside the region.
  const both = buildCastProfile(doc, {
    stem: "x", faceRegion: true, selectiveTextureCap: { room: 512, approach: 1024 },
  });
  assert.equal(both.regions.length, 1);
  assert.deepEqual(both.tiers.room.textureKeepImageIndices, [0, 1, 2, 3, 4, 5, 6, 7, 12]);
});

test("face region never fails when optional materials are absent", () => {
  const skinOnly = skinOnlyDoc();
  const region = buildFaceRegion(skinOnly);
  assert.ok(region, "skin-only cast still gets a face region");
  assertValidRegion(region, skinOnly);
  assert.deepEqual(region.materialNames, ["mpfb_skin_peds_example"]);
  assert.ok(!("fullMaterialNames" in region), "no full-detail materials were found");
  assert.equal(region.max[1], 1.8, "slab top is the skin top");
  assert.ok(region.min[1] > 1.2 && region.min[1] < 1.8, "slab covers only the head height");

  const garments = garmentOnlyDoc();
  assert.equal(buildFaceRegion(garments), null);
  const profile = buildCastProfile(garments, { stem: "x", faceRegion: true, selectiveTextureCap: 512 });
  assert.deepEqual(profile.regions, []);
  assert.deepEqual(profile.tiers.room.textureKeepImageIndices, []);
});

test("material classification protects facial detail and not garments", () => {
  const protectedNames = ["mpfb_skin_x", "SKIN_X", "mat_face", "facial_detail", "eye_left",
    "mat_library_eyes", "eyebrow_cards", "eyelash_cards", "fitted_teeth", "tooth_mesh", "tongue_mesh"];
  for (const name of protectedNames) {
    assert.equal(classifyMaterialName(name).protectTexture, true, name);
  }
  const cappedNames = ["mat_hair_short", "scrub_shirt", "prop_stethoscope", "interface_panel", "pants"];
  for (const name of cappedNames) {
    assert.equal(classifyMaterialName(name).protectTexture, false, name);
  }
  assert.equal(classifyMaterialName("eyebrow_cards").isHair, false);
  assert.equal(classifyMaterialName("mat_hair_short").isHair, true);
  assert.equal(classifyMaterialName(undefined).protectTexture, false);
});

test("CLI argument parsing keeps the legacy positional form and adds opt-in flags", () => {
  assert.deepEqual(parseCastProfileArgs(["actor.glb", "out.json"]), {
    source: "actor.glb", out: "out.json", stem: "actor", faceRegion: false, selectiveTextureCap: null,
  });
  const selective = parseCastProfileArgs(["/cast/actor.glb", "out.json",
    "--selective-texture-cap", "512", "--face-region"]);
  assert.deepEqual(selective.selectiveTextureCap, { room: 512, approach: 512 });
  assert.equal(selective.faceRegion, true);
  assert.equal(selective.stem, "actor");

  const perTier = parseCastProfileArgs(["a.glb", "o.json",
    "--selective-texture-cap=512", "--selective-room-texture-cap", "256",
    "--selective-approach-texture-cap=1024"]);
  assert.deepEqual(perTier.selectiveTextureCap, { room: 256, approach: 1024 });

  const zero = parseCastProfileArgs(["a.glb", "o.json", "--selective-texture-cap", "0"]);
  assert.equal(zero.selectiveTextureCap, null);

  assert.throws(() => parseCastProfileArgs(["a.glb"]), /Usage:/);
  assert.throws(() => parseCastProfileArgs(["a.glb", "o.json", "--bogus"]), /Unknown option/);
  assert.throws(() => parseCastProfileArgs(["a.glb", "o.json", "--selective-texture-cap"]), /Missing value/);
  assert.throws(() => parseCastProfileArgs(["a.glb", "o.json", "--selective-texture-cap", "12.5"]), /Invalid value/);
  assert.throws(() => parseCastProfileArgs(["a.glb", "o.json", "--selective-texture-cap", "99999"]), /Invalid value/);
});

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
