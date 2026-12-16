// cast-profile.mjs <glb> <out.json>: tier profile for a shipped MPFB cast GLB.
// Gated 2026-12-15 (body-lod-gate-capture.ts) on six cast actors at 2.7 m and 6.3 m.
// room: retain 0.15, eyelash cards dropped, hair retain 0.6; approach: retain 0.2, hair 0.8.
// Both tiers keep every texture at source resolution (textureMax 0): rendering runs server-side through OpenCloudXR,
// and the 512 room cap hid the scanned fabric weave at the room tier (operator order 2026-12-16).
// Eyes, teeth and tongue are never decimated. Eyebrow cards stay at full detail in both tiers: once vertex compaction
// let them simplify, the ED nurse's brows faded at 6.3 m (lod4 gate, 2026-12-16), and an approach tier that still
// simplified them carried fewer triangles than room for Robert Hayes (24,386 vs 33,495).
import fs from "node:fs";
const [src, out] = process.argv.slice(2);
const b = fs.readFileSync(src);
const j = JSON.parse(b.subarray(20, 20 + b.readUInt32LE(12)).toString());
const used = new Set(j.meshes.flatMap((m) => m.primitives.map((p) => j.materials[p.material]?.name).filter(Boolean)));
const names = [...used];
const decimate = names.filter((n) => !/eye(?!brow|lash)|teeth|tongue/i.test(n));
const hair = names.filter((n) => /hair/i.test(n) && !/eyebrow|eyelash/i.test(n));
const lash = names.filter((n) => /eyelash/i.test(n));
const brow = names.filter((n) => /eyebrow/i.test(n));
const by = (r) => ({ ...Object.fromEntries(hair.map((n) => [n, r])), ...Object.fromEntries(brow.map((n) => [n, 1])) });
const profile = {
  regions: [],
  // Hold skin and garment rows that come within 2 x errorLimit of each other in a runtime pose (cloth-cover.mjs):
  // decimating them pushed Robert Hayes's chest and Kevin's upper sleeve skin through the cloth (lod gate 2026-12-16).
  clothContact: { stem: src.split("/").pop().replace(/\.glb$/, "") },
  tiers: {
    room: { textureMax: 0, retainRatio: 0.15, errorLimit: 0.01, decimateMaterialNames: decimate, dropMaterialNames: lash,
      retainRatioByMaterial: by(0.6),
      keepMorphTargetNames: ["mouth-open", "eye-left-closure", "eye-right-closure", "eye-left-slit", "eye-right-slit"] },
    approach: { textureMax: 0, retainRatio: 0.2, errorLimit: 0.01, decimateMaterialNames: decimate, retainRatioByMaterial: by(0.8), compactVertices: false },
  },
};
if (!lash.length) delete profile.tiers.room.dropMaterialNames;
fs.writeFileSync(out, `${JSON.stringify(profile, null, 1)}\n`);
console.log(src.split("/").pop(), "decimate", decimate.length, "hair", hair.length, "lash", lash.length, "kept", names.filter((n) => !decimate.includes(n)).join(","));
