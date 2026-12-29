// cast-profile.mjs <glb> <out.json> [--selective-texture-cap <px>]
//   [--selective-room-texture-cap <px>] [--selective-approach-texture-cap <px>] [--face-region]
// Writes the tier profile for a shipped MPFB cast GLB.
// Gated 2026-12-15 (body-lod-gate-capture.ts) on six cast actors at 2.7 m and 6.3 m.
// room: retain 0.15, eyelash cards dropped, hair retain 0.6; approach: retain 0.2, hair 0.8.
// By default both tiers keep every texture at source resolution (textureMax 0): rendering runs
// server-side through OpenCloudXR, and the 512 room cap hid the scanned fabric weave at the room
// tier (operator order 2026-12-16). --selective-texture-cap is the opt-in exception: it caps only
// garment/clothing/prop textures and lists every skin/face/eye/eyebrow/eyelash/teeth/tongue image
// in textureKeepImageIndices so facial detail is never reduced. --face-region additionally emits
// one derived `face` region (@station-humanoid-lod-lib/cast-profile).
// Eyes, teeth and tongue are never decimated. Eyebrow cards stay at full detail in both tiers: once vertex compaction
// let them simplify, the ED nurse's brows faded at 6.3 m (lod4 gate, 2026-12-16), and an approach tier that still
// simplified them carried fewer triangles than room for Robert Hayes (24,386 vs 33,495).
import fs from "node:fs";
import {
  buildCastProfile,
  collectUsedMaterialNames,
  parseCastProfileArgs,
  protectedTextureImageIndices,
} from "@station-humanoid-lod-lib/cast-profile";

try {
  const args = parseCastProfileArgs(process.argv.slice(2));
  const b = fs.readFileSync(args.source);
  const j = JSON.parse(b.subarray(20, 20 + b.readUInt32LE(12)).toString());
  const profile = buildCastProfile(j, {
    stem: args.stem, selectiveTextureCap: args.selectiveTextureCap, faceRegion: args.faceRegion,
  });
  fs.writeFileSync(args.out, `${JSON.stringify(profile, null, 1)}\n`);
  const names = collectUsedMaterialNames(j);
  const hair = names.filter((n) => /hair/i.test(n) && !/eyebrow|eyelash/i.test(n));
  const lash = names.filter((n) => /eyelash/i.test(n));
  const decimate = profile.tiers.room.decimateMaterialNames;
  const extra = args.selectiveTextureCap
    ? ` textureCap room=${profile.tiers.room.textureMax} approach=${profile.tiers.approach.textureMax}`
      + ` keptImages=${protectedTextureImageIndices(j).length}` : "";
  const face = args.faceRegion ? ` faceRegion=${profile.regions.length ? "face" : "none"}` : "";
  const suffix = extra + face;
  console.log(args.source.split("/").pop(), "decimate", decimate.length, "hair", hair.length, "lash", lash.length,
    "kept", names.filter((n) => !decimate.includes(n)).join(","), ...(suffix ? [suffix.trimStart()] : []));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
