#!/usr/bin/env node
// rebuild-shipped.mjs <stem> [<stem> ...]: regenerate a shipped body-LOD catalog after its cast GLB is re-shipped.
//   pnpm lod:rebuild mpfb-peds-nurse-kevin
//   pnpm lod:rebuild -- --quest mpfb-peds-nurse-kevin
//   pnpm lod:rebuild -- --source-only mpfb-peds-nurse-kevin   (only removes unused images; the smaller copies stay as they ship)
// Removes images no material uses from apps/ui-xr/public/generated-humanoids/<stem>.glb, then writes the tier profile with cast-profile.mjs, builds
// with build.mjs, and replaces lod/<stem>/{manifest.json,tiers/room.glb,tiers/approach.glb}. The full tier is the
// shipped GLB itself and is not copied. The source and both tiers are then ingested into the asset store. Re-run the visual gate if the actor's geometry changed shape.
// The default rebuild keeps every texture at source resolution (textureMax 0): rendering runs
// server-side through OpenCloudXR, and a cap hid the scanned fabric weave at the room tier
// (operator order 2026-12-16). OpenCloudXR and the default shipped tiers therefore stay high-quality.
// --quest rebuilds only the native-Quest siblings tiers/{room,approach}.quest.glb, with selective
// 2048 px caps bounding only garment/clothing/prop textures; skin, face, eye, eyebrow, eyelash,
// teeth and tongue textures stay at source resolution via textureKeepImageIndices. The default
// tiers and index are untouched in --quest mode; the catalog manifest only gains/updates its
// questTiers records (url/bytes/sha256 per sibling, default tier records unchanged), so the
// Quest bytes are ingested with that manifest as provenance and the licences gate records them
// the same way it records the default tiers. A default rebuild likewise preserves any existing
// questTiers records, since it does not touch the Quest files.
// No face-region flag in either mode: it makes the regional face
// bundle unavailable (room drops facial morph targets) and raises room triangle counts, while
// selective caps already preserve face/skin detail on Quest.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { pruneShipped } from "./prune-shipped.mjs";

const station = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repo = resolve(station, "../../../..");
const humanoids = join(repo, "apps/ui-xr/public/generated-humanoids");
const argv = process.argv.slice(2);
const questOnly = argv.includes("--quest") || argv.includes("--quest-variants");
const sourceOnly = argv.includes("--source-only");
if (sourceOnly && questOnly) throw new Error("--source-only and --quest exclude each other");
const stems = argv.filter((arg) => !arg.startsWith("-"));
if (!stems.length) throw new Error("usage: pnpm lod:rebuild [-- --quest | --source-only] <stem> [<stem> ...]");
const RECIPE = [
  "packages/openclinxr/stations/humanoid-lod/room/rebuild-shipped.mjs",
  "packages/openclinxr/stations/humanoid-lod/room/cast-profile.mjs",
  "packages/openclinxr/stations/humanoid-lod/build.mjs",
];
const ingest = (...paths) =>
  execFileSync(process.execPath, ["--import", "tsx", join(repo, "tools/openclinxr/asset-store/runtime-assets.ts"), "ingest", ...paths], { cwd: repo, stdio: "inherit" });
for (const stem of stems) {
  const source = join(humanoids, `${stem}.glb`);
  if (!existsSync(source)) throw new Error(`${source} does not exist; run pnpm assets:materialize`);
  if (!questOnly) console.log(`lod:rebuild ${stem}: unused images removed`, pruneShipped(humanoids, stem));
  if (sourceOnly) {
    ingest(relative(repo, source));
    continue;
  }
  const work = mkdtempSync(join(tmpdir(), `lod-${stem}-`));
  try {
    const profile = join(work, `${stem}.profile.json`);
    const castArgs = questOnly
      ? ["--selective-room-texture-cap", "2048", "--selective-approach-texture-cap", "2048"]
      : [];
    execFileSync(process.execPath, [join(station, "room/cast-profile.mjs"), source, profile, ...castArgs], { stdio: "inherit" });
    execFileSync(process.execPath, [join(station, "build.mjs"), "--source", source, "--profile", profile, "--out", join(work, "catalog")], { stdio: "inherit" });
    const target = join(humanoids, "lod", stem);
    mkdirSync(join(target, "tiers"), { recursive: true });
    const rel = (file) => relative(repo, file);
    if (questOnly) {
      for (const tier of ["room", "approach"]) {
        copyFileSync(join(work, `catalog/tiers/${tier}.glb`), join(target, `tiers/${tier}.quest.glb`));
      }
      const { tiers } = JSON.parse(readFileSync(join(work, "catalog/manifest.json"), "utf8"));
      // Pin the Quest siblings in the shipped catalog manifest (the record the licences gate
      // checks), hashed from the shipped files themselves so a rebuild never leaves a stale sha.
      // Default tier records are not touched; parseHumanoidLodCatalog ignores questTiers.
      const manifestPath = join(target, "manifest.json");
      if (!existsSync(manifestPath)) throw new Error(`${manifestPath} does not exist; run pnpm lod:rebuild ${stem} before --quest`);
      const catalog = JSON.parse(readFileSync(manifestPath, "utf8"));
      catalog.questTiers = Object.fromEntries(["room", "approach"].map((tier) => {
        const bytes = readFileSync(join(target, `tiers/${tier}.quest.glb`));
        return [tier, { url: `tiers/${tier}.quest.glb`, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") }];
      }));
      writeFileSync(manifestPath, `${JSON.stringify(catalog, null, 2)}\n`);
      console.log(`lod:rebuild --quest ${stem}: room ${tiers.room.triangles} tris, approach ${tiers.approach.triangles} tris (Quest siblings only; default tiers unchanged)`);
      // New Quest paths need a tracked provenance sidecar: the catalog manifest for this stem.
      ingest(
        ...["room", "approach"].map((tier) => rel(join(target, `tiers/${tier}.quest.glb`))),
        "--provenance", rel(manifestPath),
        ...RECIPE.flatMap((file) => ["--recipe", file]),
      );
    } else {
      const manifestPath = join(target, "manifest.json");
      const priorQuestTiers = existsSync(manifestPath)
        ? JSON.parse(readFileSync(manifestPath, "utf8")).questTiers
        : undefined;
      copyFileSync(join(work, "catalog/manifest.json"), manifestPath);
      // The Quest siblings are not rebuilt here, so their records survive the new manifest.
      if (priorQuestTiers !== undefined) {
        const catalog = JSON.parse(readFileSync(manifestPath, "utf8"));
        catalog.questTiers = priorQuestTiers;
        writeFileSync(manifestPath, `${JSON.stringify(catalog, null, 2)}\n`);
      }
      for (const tier of ["room", "approach"]) copyFileSync(join(work, `catalog/tiers/${tier}.glb`), join(target, `tiers/${tier}.glb`));
      const indexFile = join(humanoids, "lod/index.json");
      const index = JSON.parse(readFileSync(indexFile, "utf8"));
      index.stems = [...new Set([...index.stems, stem])].sort();
      writeFileSync(indexFile, `${JSON.stringify(index, null, 2)}\n`);
      const { tiers } = JSON.parse(readFileSync(join(target, "manifest.json"), "utf8"));
      console.log(`lod:rebuild ${stem}: room ${tiers.room.triangles} tris, approach ${tiers.approach.triangles} tris`);
      // The source and its tiers are store-held (tools/openclinxr/asset-store/runtime-assets.json): record the new bytes.
      ingest(rel(source), ...["room", "approach"].map((tier) => rel(join(target, `tiers/${tier}.glb`))));
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
