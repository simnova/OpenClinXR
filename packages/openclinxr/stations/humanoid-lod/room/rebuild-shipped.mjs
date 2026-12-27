#!/usr/bin/env node
// rebuild-shipped.mjs <stem> [<stem> ...]: regenerate a shipped body-LOD catalog after its cast GLB is re-shipped.
//   pnpm lod:rebuild mpfb-peds-nurse-kevin
// Reads apps/ui-xr/public/generated-humanoids/<stem>.glb, writes the tier profile with cast-profile.mjs, builds
// with build.mjs, and replaces lod/<stem>/{manifest.json,tiers/room.glb,tiers/approach.glb}. The full tier is the
// shipped GLB itself and is not copied. The source and both tiers are then ingested into the asset store. Re-run the visual gate if the actor's geometry changed shape.
// Selective caps (2048, room + approach) bound only garment/clothing/prop textures; skin, face, eye,
// eyebrow, eyelash, teeth and tongue textures stay at source resolution via textureKeepImageIndices.
// No face-region flag: it makes the regional face bundle unavailable (room drops facial morph targets)
// and raises room triangle counts, while selective caps already preserve face/skin detail.
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const station = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repo = resolve(station, "../../../..");
const humanoids = join(repo, "apps/ui-xr/public/generated-humanoids");
const stems = process.argv.slice(2);
if (!stems.length) throw new Error("usage: pnpm lod:rebuild <stem> [<stem> ...]");
for (const stem of stems) {
  const source = join(humanoids, `${stem}.glb`);
  if (!existsSync(source)) throw new Error(`${source} does not exist; run pnpm assets:materialize`);
  const work = mkdtempSync(join(tmpdir(), `lod-${stem}-`));
  try {
    const profile = join(work, `${stem}.profile.json`);
    execFileSync(process.execPath, [join(station, "room/cast-profile.mjs"), source, profile, "--selective-room-texture-cap", "2048", "--selective-approach-texture-cap", "2048"], { stdio: "inherit" });
    execFileSync(process.execPath, [join(station, "build.mjs"), "--source", source, "--profile", profile, "--out", join(work, "catalog")], { stdio: "inherit" });
    const target = join(humanoids, "lod", stem);
    mkdirSync(join(target, "tiers"), { recursive: true });
    copyFileSync(join(work, "catalog/manifest.json"), join(target, "manifest.json"));
    for (const tier of ["room", "approach"]) copyFileSync(join(work, `catalog/tiers/${tier}.glb`), join(target, `tiers/${tier}.glb`));
    const indexFile = join(humanoids, "lod/index.json");
    const index = JSON.parse(readFileSync(indexFile, "utf8"));
    index.stems = [...new Set([...index.stems, stem])].sort();
    writeFileSync(indexFile, `${JSON.stringify(index, null, 2)}\n`);
    const { tiers } = JSON.parse(readFileSync(join(target, "manifest.json"), "utf8"));
    console.log(`lod:rebuild ${stem}: room ${tiers.room.triangles} tris, approach ${tiers.approach.triangles} tris`);
    // The source and its tiers are store-held (tools/openclinxr/asset-store/runtime-assets.json): record the new bytes.
    const rel = (file) => relative(repo, file);
    execFileSync("pnpm", ["exec", "tsx", join(repo, "tools/openclinxr/asset-store/runtime-assets.ts"), "ingest", rel(source), ...["room", "approach"].map((tier) => rel(join(target, `tiers/${tier}.glb`)))], { cwd: repo, stdio: "inherit" });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
