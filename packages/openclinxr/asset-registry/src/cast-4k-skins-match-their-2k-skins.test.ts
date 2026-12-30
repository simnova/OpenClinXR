import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * A person streamed with a 4K skin must look like the same person at 2K. Robert once did not:
 * his 2K skin was rebuilt and the 4K one was left behind with another face and a paler tone.
 */
const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const HUMANOIDS = join(ROOT, "apps/ui-xr/public/generated-humanoids");
const CANDIDATES = join(ROOT, "apps/ui-xr/public/xr-assets/humanoids/candidates");
const readJson = <T>(path: string): T => JSON.parse(readFileSync(path, "utf8")) as T;
const cast = readJson<{ staysAt2k: Record<string, string> }>(join(ROOT, "tools/openclinxr/asset-pipeline/skin/case-skin/high-tier-cast.json"));
const { stems } = readJson<{ stems: string[] }>(join(HUMANOIDS, "skin-high/index.json"));
const REBUILD = "run: mise exec -- python3 tools/openclinxr/asset-pipeline/skin/case-skin/high_tier.py build";

type Glb = {
  materials: Array<{ name?: string; pbrMetallicRoughness?: { baseColorTexture?: { index: number } } }>;
  textures: Array<{ source?: number; extensions?: { EXT_texture_webp?: { source: number } } }>;
  images: Array<{ bufferView: number }>;
  bufferViews: Array<{ byteOffset?: number; byteLength: number }>;
};

/** SHA-256 of the colour picture the visible skin material of a GLB carries. */
function skinColourSha256(path: string): string {
  const bytes = readFileSync(path);
  const jsonLength = bytes.readUInt32LE(12);
  const doc = JSON.parse(bytes.toString("utf8", 20, 20 + jsonLength)) as Glb;
  const skin = doc.materials.find((material) => {
    const name = (material.name ?? "").toLowerCase();
    return name.includes("skin") && !name.includes("hidden") && material.pbrMetallicRoughness?.baseColorTexture;
  });
  const texture = doc.textures[skin?.pbrMetallicRoughness?.baseColorTexture?.index ?? -1];
  const image = doc.images[texture?.source ?? texture?.extensions?.EXT_texture_webp?.source ?? -1];
  const view = doc.bufferViews[image?.bufferView ?? -1];
  if (view === undefined) throw new Error(`${path} has no visible skin material with a colour map`);
  const start = 20 + jsonLength + 8 + (view.byteOffset ?? 0);
  return createHash("sha256").update(bytes.subarray(start, start + view.byteLength)).digest("hex");
}

describe("cast 4K skins", () => {
  it.each(stems)("%s was made from the 2K skin it ships with", (stem) => {
    const manifest = readJson<{ provenance: { madeFrom?: { skin2kSha256: string } } }>(join(HUMANOIDS, "skin-high", stem, "manifest.json"));
    const moving = join(CANDIDATES, `${stem}.motion-bind.glb`);
    for (const file of [join(HUMANOIDS, `${stem}.glb`), ...(existsSync(moving) ? [moving] : [])]) {
      expect(manifest.provenance.madeFrom?.skin2kSha256, `${file}; ${REBUILD}`).toBe(skinColourSha256(file));
    }
  });

  it("covers every shipped person whose skin has a recipe, or says why not", () => {
    const { actorByGlb: recipes } = readJson<{ actorByGlb: Record<string, string> }>(join(ROOT, "tools/openclinxr/asset-pipeline/skin/case-skin/cast.json"));
    const shipped = readdirSync(HUMANOIDS).filter((name) => name.endsWith(".glb")).map((name) => name.slice(0, -4));
    const missing = shipped.filter((stem) => stem in recipes && !stems.includes(stem) && !(stem in cast.staysAt2k));
    expect(missing, REBUILD).toEqual([]);
    expect(stems.filter((stem) => !existsSync(join(HUMANOIDS, `${stem}.glb`)))).toEqual([]);
  });
});
