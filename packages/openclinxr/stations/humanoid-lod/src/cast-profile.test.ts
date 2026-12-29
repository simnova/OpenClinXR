import { describe, expect, it } from "vitest";
// The cast-profile part is plain .mjs with no declarations; the cast below
// types the small surface these tests use. Runtime resolution is handled by
// Vitest/Vite through the part's published entry.
// @ts-expect-error -- @station-humanoid-lod-lib/cast-profile ships .mjs with no .d.ts
import * as castProfileLib from "@station-humanoid-lod-lib/cast-profile";

type CastDoc = Record<string, unknown>;
type TierProfile = {
  textureMax: number;
  textureKeepImageIndices?: number[];
  retainRatio: number;
  decimateMaterialNames: string[];
  dropMaterialNames?: string[];
  [key: string]: unknown;
};
type CastProfile = {
  regions: FaceRegion[];
  clothContact: { stem: string };
  tiers: { room: TierProfile; approach: TierProfile };
};
type FaceRegion = {
  name: string;
  min: number[];
  max: number[];
  feather: number[];
  materialNames?: string[];
  fullMaterialNames?: string[];
  [key: string]: unknown;
};
const { buildCastProfile, protectedTextureImageIndices } =
  castProfileLib as unknown as {
    buildCastProfile: (doc: CastDoc, options?: Record<string, unknown>) => CastProfile;
    protectedTextureImageIndices: (doc: CastDoc) => number[];
  };

// Synthetic cast document: 0 skin (images 0,1,2 incl. skin-shade extension), 1 eyes (3),
// 2 teeth (4), 3 tongue (5), 4 eyebrow (6), 5 eyelash (7), 6 hair (8), 7 shirt (9,10),
// 8 prop (11), 9 facial (12). Mirrors @station-humanoid-lod-lib/cast-profile's
// cast-profile.test.mjs; room/cast-profile-cli.test.mjs covers CLI wiring.
function castDoc(): CastDoc {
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
  const bounds: [number[], number[]][] = [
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
  const tex = (index: number) => ({ index });
  const imageNames = ["skin_color", "skin_normal", "skin_detail", "eye_color", "teeth_color",
    "tongue_color", "brow_color", "lash_color", "hair_color", "shirt_color", "shirt_normal",
    "prop_color", "facial_color"];
  return {
    asset: { version: "2.0" },
    materials: [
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
    ],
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

function skinOnlyDoc(): CastDoc {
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

describe("cast profile defaults (OpenCloudXR Mac high-quality path)", () => {
  it("preserves textureMax 0 and empty regions with the legacy tiering", () => {
    const profile = buildCastProfile(castDoc(), { stem: "mpfb-peds-nurse-kevin" });
    expect(profile.regions).toEqual([]);
    expect(profile.tiers.room.textureMax).toBe(0);
    expect(profile.tiers.approach.textureMax).toBe(0);
    expect(profile.tiers.room).not.toHaveProperty("textureKeepImageIndices");
    expect(profile.tiers.approach).not.toHaveProperty("textureKeepImageIndices");
    expect(profile.clothContact.stem).toBe("mpfb-peds-nurse-kevin");
    expect(profile.tiers.room.retainRatio).toBe(0.15);
    expect(profile.tiers.approach.retainRatio).toBe(0.2);
    expect(profile.tiers.room.decimateMaterialNames).not.toContain(
      "mat_makeclothes_library_eyes_peds_example");
    expect(profile.tiers.room.decimateMaterialNames).not.toContain(
      "mat_openclinxr_fitted_teeth_mpfb_peds_example_mesh");
    expect(profile.tiers.room.dropMaterialNames).toEqual([
      "openclinxr_fitted_eyelash_mindfront_eyelashes_01_mpfb_peds_example_mat"]);
  });
});

describe("selective non-skin texture reduction", () => {
  it("keeps every skin/face/eye/teeth/tongue/brow/lash image and caps only garments", () => {
    const doc = castDoc();
    const profile = buildCastProfile(doc, {
      stem: "x", selectiveTextureCap: { room: 512, approach: 1024 },
    });
    expect(profile.tiers.room.textureMax).toBe(512);
    expect(profile.tiers.approach.textureMax).toBe(1024);
    const expectedKeep = [0, 1, 2, 3, 4, 5, 6, 7, 12];
    expect(profile.tiers.room.textureKeepImageIndices).toEqual(expectedKeep);
    expect(profile.tiers.approach.textureKeepImageIndices).toEqual(expectedKeep);
    expect(protectedTextureImageIndices(doc)).toEqual(expectedKeep);
    for (const capped of [8, 9, 10, 11]) {
      expect(expectedKeep).not.toContain(capped);
    }
  });

  it("protects a skin image even when a garment material shares its texture", () => {
    const doc = structuredClone(castDoc());
    const materials = doc["materials"] as { pbrMetallicRoughness: { baseColorTexture: { index: number } } }[];
    materials[7]!.pbrMetallicRoughness.baseColorTexture = { index: 0 };
    const keep = protectedTextureImageIndices(doc);
    expect(keep).toContain(0);
    expect(keep).not.toContain(10);
  });
});

describe("face region", () => {
  it("generates a schema-valid face region from skin/eye/teeth/tongue/brow/lash materials", () => {
    const doc = castDoc();
    // Through the published buildCastProfile (the face-region derivation is
    // its internal caller): the emitted region is the same object.
    const region = buildCastProfile(doc, { stem: "x", faceRegion: true }).regions[0]!;
    expect(region.name).toBe("face");
    expect(region.name).toMatch(/^[a-z][a-z0-9-]{0,63}$/);
    expect(region.min.every((v: number, c: number) => v < region.max[c]!)).toBe(true);
    expect(region.feather.every((size: number, c: number) =>
      size >= 0 && size * 2 <= region.max[c]! - region.min[c]!)).toBe(true);
    expect(region.materialNames).toEqual(["mpfb_skin_peds_example", "facial_detail_peds_example"]);
    expect(new Set(region.fullMaterialNames)).toEqual(new Set([
      "mat_makeclothes_library_eyes_peds_example",
      "mat_openclinxr_fitted_teeth_mpfb_peds_example_mesh",
      "mat_openclinxr_fitted_tongue_mpfb_peds_example_mesh",
      "openclinxr_fitted_eyebrow_mindfront_eyebrows_05_mpfb_peds_example_mat",
      "openclinxr_fitted_eyelash_mindfront_eyelashes_01_mpfb_peds_example_mat",
    ]));
    const materialNames = new Set((doc["materials"] as { name: string }[]).map((m) => m.name));
    for (const name of [...(region.materialNames ?? []), ...(region.fullMaterialNames ?? [])]) {
      expect(materialNames.has(name)).toBe(true);
    }
    // Contains the full-detail primitive bounds, clamped inside the skin bounds.
    expect(region.min[1]).toBeLessThanOrEqual(1.48);
    expect(region.max[1]).toBeGreaterThanOrEqual(1.72);
    expect(buildCastProfile(doc, { stem: "x", faceRegion: true }).regions).toEqual([region]);
  });

  it("still generates a valid region when optional face materials are absent", () => {
    const region = buildCastProfile(skinOnlyDoc(), { stem: "x", faceRegion: true }).regions[0]!;
    expect(region).not.toBeNull();
    expect(region.materialNames).toEqual(["mpfb_skin_peds_example"]);
    expect(region).not.toHaveProperty("fullMaterialNames");
    expect(region.min.every((v: number, c: number) => v < region.max[c]!)).toBe(true);

    const garmentsOnly: CastDoc = {
      materials: [{ name: "scrub_shirt", pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
      textures: [{ source: 0 }],
      images: [{ name: "shirt_color", mimeType: "image/png", bufferView: 0 }],
      accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3",
        min: [-0.25, 0.9, -0.15], max: [0.25, 1.45, 0.18] }],
      meshes: [{ name: "actor", primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
    };
    const garmentsProfile = buildCastProfile(garmentsOnly, { stem: "x", faceRegion: true });
    expect(garmentsProfile.regions[0]).toBeUndefined();
    expect(garmentsProfile.regions).toEqual([]);
  });
});

describe("material classification", () => {
  it("protects facial detail names and leaves garments reducible", () => {
    // Through the published protectedTextureImageIndices (the classifier is
    // its internal caller): a protected name keeps image 0, a garment does not.
    const docForName = (name: string): CastDoc => ({
      materials: [{ name, pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
      textures: [{ source: 0 }],
      images: [{ name: "img", mimeType: "image/png", bufferView: 0 }],
      accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [1, 1, 0] }],
      meshes: [{ name: "actor", primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
    });
    for (const name of ["mpfb_skin_x", "facial_detail", "eyes", "eyebrow_cards",
      "eyelash_cards", "fitted_teeth", "tongue_mesh"]) {
      expect(protectedTextureImageIndices(docForName(name)), name).toEqual([0]);
    }
    for (const name of ["hair_short", "scrub_shirt", "pants", "interface_panel"]) {
      expect(protectedTextureImageIndices(docForName(name)), name).toEqual([]);
    }
    // Eyebrow cards are not treated as hair by the published profile (retain 1).
    const byMaterial = buildCastProfile(castDoc(), { stem: "x" }).tiers.room["retainRatioByMaterial"] as Record<string, number>;
    expect(byMaterial["openclinxr_fitted_eyebrow_mindfront_eyebrows_05_mpfb_peds_example_mat"]).toBe(1);
  });
});
