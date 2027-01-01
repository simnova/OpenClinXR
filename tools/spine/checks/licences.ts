import { runProgram } from "../../openclinxr/safety/run-program.js";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadManifest } from "../../openclinxr/asset-store/runtime-assets.js";
import {
  affectedContext,
  fail,
  glbMeshNames,
  logMode,
  readGlbJson,
  REPO,
  sha256File,
  tmpDir,
  type Check,
} from "../lib.js";

// Minimum copied logic (tools/openclinxr/evidence/licence/* is off-limits): every MakeClothes
// library family in SUBCOMPONENT_CLEARANCE, in table order, with the credit of the CC-BY rows,
// plus the deriveCopyrightNotice shape (Contains-credits + per-body notice URL). A
// `makeclothes_library_` mesh matching no row has unrecorded rights: the punkduck tight jeans
// shipped uncredited for months because the CC-BY rows were the only ones listed here.
const NOTICES_BASE = "https://developers.simnova.com/OpenClinXR/attribution.html";
type LibraryRow = { meshMatch: string; credit?: string };
export const LIBRARY_TABLE: readonly LibraryRow[] = [
  { meshMatch: "makeclothes_library_eyes_low_poly" },
  { meshMatch: "makeclothes_library_footwear_toigo_mj_cloth_shoes" },
  { meshMatch: "makeclothes_library_footwear_culturalibre_male_boots" },
  { meshMatch: "makeclothes_library_hair_toigo" },
  { meshMatch: "makeclothes_library_hair_mhair02" },
  { meshMatch: "makeclothes_library_toigo_t_shirt" },
  { meshMatch: "makeclothes_library_toigo_basic_tucked_t_shirt" },
  { meshMatch: "makeclothes_library_cargo_pants" },
  { meshMatch: "makeclothes_library_bootcut_jeans", credit: "Elvaerwyn, pants02 elvs_jeans_bootcut, CC-BY" },
  { meshMatch: "makeclothes_library_straight_leg_jeans", credit: "Elvaerwyn, pants02 elvs_jeans_straight_leg, CC-BY" },
  { meshMatch: "makeclothes_library_female_tight_jeans", credit: "punkduck, pants02, CC BY 3.0" },
  { meshMatch: "makeclothes_library_lab_coat" },
  { meshMatch: "makeclothes_library_scrub_shirt", credit: "WojackOWL, Medical Scrubs Kit, CC-BY" },
  { meshMatch: "Scrub_Shirt", credit: "WojackOWL, Medical Scrubs Kit, CC-BY" },
  { meshMatch: "makeclothes_library_scrub_pants", credit: "WojackOWL, Medical Scrubs Kit, CC-BY" },
  { meshMatch: "makeclothes_library_gown" },
  // K6: the hospital gown is TWO library garments in one cloth — the
  // WojackOWL scrub shirt (CC-BY, credit obligatory) over the Joel Palmius
  // crudegown skirt (CC0 by row-54's own header; credited here though CC0
  // obliges nothing, so the joined mesh never ships under one credit).
  { meshMatch: "openclinxr_real_garment_hospital_gown_mpfb_", credit: "WojackOWL, Medical Scrubs Kit, CC-BY; Joel Palmius, crudegown, CC0" },
];

// Fabric scans baked into cast garments by apply_garment_fabric_maps.py ship as images named
// `openclinxr_fabric_<scan>_<map>_<garment>`. Each scan must be pinned in the stage's source
// manifest with a CC0 licence (ledger row-53, SUBCOMPONENT_CLEARANCE fabric rows); an image
// naming any other scan has unrecorded rights.
const FABRIC_MANIFEST = join(REPO, "tools/openclinxr/asset-pipeline/makeclothes/fabric-sources.manifest.json");
const FABRIC_IMAGE_PREFIX = "openclinxr_fabric_";

export function clearedFabricScans(): string[] {
  const manifest = JSON.parse(readFileSync(FABRIC_MANIFEST, "utf8")) as {
    sources: Record<string, { licence?: string }>;
  };
  return Object.entries(manifest.sources)
    .filter(([, source]) => typeof source.licence === "string" && source.licence.startsWith("CC0"))
    .map(([id]) => id);
}

/** The first fabric image whose scan no cleared manifest row records, or undefined. */
function unrecordedFabricImage(json: Record<string, unknown>, scans: readonly string[]): string | undefined {
  return namesOf(json, "images").find(
    (name) => name.startsWith(FABRIC_IMAGE_PREFIX) && !scans.some((scan) => name.startsWith(`${FABRIC_IMAGE_PREFIX}${scan}_`)),
  );
}

// CharMorph character packs are CC-BY content, not tooling: Antonia is CC BY 3.0 (Olaf
// Delgado-Friedrichs et al.), Reom is CC BY (ComplexAce / Hope). Six derived candidates shipped
// uncredited until 2026-12-16. A CharMorph-derived GLB under apps/ui-xr/public needs a row here
// (path relative to the repo, and the credit its asset.copyright must contain). known-gaps.txt
// cannot waive the missing row.
type CharMorphRow = { path: string; credit: string };
export const CHARMORPH_CLEARANCE: readonly CharMorphRow[] = [];
const CHARMORPH_MARKER = /charmorph/i;
// CharMorph names the exported body mesh after its character pack.
const CHARMORPH_BODY_MESHES = new Set(["antonia", "reom"]);
const UNCLEARED_CHARMORPH = "uncleared-charmorph";

function namesOf(json: Record<string, unknown>, key: string): string[] {
  const items = (json[key] ?? []) as Array<{ name?: unknown }>;
  return items.map((item) => (typeof item.name === "string" ? item.name : ""));
}

/** A path, node, mesh or material naming CharMorph, or a mesh named for a CharMorph character. */
export function isCharMorphDerived(glb: string, json: Record<string, unknown>): boolean {
  if (CHARMORPH_MARKER.test(glb.split("/").pop() ?? "")) return true;
  const named = [...namesOf(json, "nodes"), ...namesOf(json, "meshes"), ...namesOf(json, "materials")];
  if (named.some((name) => CHARMORPH_MARKER.test(name))) return true;
  return glbMeshNames(json).some((name) => CHARMORPH_BODY_MESHES.has(name.toLowerCase()));
}

function charMorphViolation(glb: string, table: readonly CharMorphRow[]): string | null {
  const json = readGlbJson(glb);
  if (!isCharMorphDerived(glb, json)) return null;
  const row = table.find((entry) => glb === join(REPO, entry.path) || glb.endsWith(`/${entry.path}`));
  if (!row) return UNCLEARED_CHARMORPH;
  const actual = (json["asset"] as Record<string, unknown> | undefined)?.["copyright"];
  return typeof actual === "string" && actual.includes(row.credit) ? null : "missing-attribution";
}

/** Whether a known-gaps line waives a live violation entry. */
function gapCovers(entry: string, kind: string, gaps: Iterable<string>): boolean {
  if (kind === UNCLEARED_CHARMORPH) return false;
  return [...gaps].some((gap) => gap === entry || gap.startsWith(`${entry} `));
}

function expectedCopyright(meshNames: string[], bodyId: string, table: readonly LibraryRow[]): string | undefined {
  const credits: string[] = [];
  for (const entry of table) {
    if (entry.credit && meshNames.some((name) => name.includes(entry.meshMatch)) && !credits.includes(entry.credit)) {
      credits.push(entry.credit);
    }
  }
  if (credits.length === 0) return undefined;
  return `Contains ${credits.join("; ")}. Notices: ${NOTICES_BASE}#${bodyId}`;
}

/** The first library mesh whose rights no row records, or undefined. */
function unrecordedLibraryMesh(meshNames: string[], table: readonly LibraryRow[]): string | undefined {
  return meshNames.find(
    (name) => name.includes("makeclothes_library_") && !table.some((entry) => name.includes(entry.meshMatch)),
  );
}

/** Credit in the bytes, and the anchor the credit points at on the notice page. */
function attributionViolation(
  glb: string,
  bodyId: string,
  notice: string,
  table: readonly LibraryRow[],
  fabricScans: readonly string[],
): string | null {
  const json = readGlbJson(glb);
  const names = glbMeshNames(json);
  if (unrecordedLibraryMesh(names, table)) return "unrecorded-component";
  if (unrecordedFabricImage(json, fabricScans)) return "unrecorded-component";
  const expected = expectedCopyright(names, bodyId, table);
  const actual = (json["asset"] as Record<string, unknown> | undefined)?.["copyright"];
  if (expected === undefined ? actual !== undefined : actual !== expected) return "missing-attribution";
  if (expected !== undefined && !notice.includes(`id="${bodyId}"`)) return "missing-notice-anchor";
  return null;
}

const GAPS_FILE = join(REPO, "tools/spine/known-gaps.txt");
const NOTICE = join(REPO, "docs/attribution.html");

type Rec = Record<string, unknown>;

type Violation = { path: string; kind: string };

// A body-LOD tier (generated-humanoids/lod/<stem>/tiers/<tier>.glb) is recorded by its catalog
// manifest, which pins the tier's sha256, and carries the shipped <stem> GLB's credits. The native-
// Quest siblings (<tier>.quest.glb) are recorded the same way, under the manifest's questTiers
// (a separate record: their sha256 differs from the default tier's, and neither substitutes).
const LOD_TIER = /\/generated-humanoids\/lod\/([^/]+)\/tiers\/(room|approach)(\.quest)?\.glb$/;

function checkOne(
  glb: string,
  notice: string,
  table: readonly LibraryRow[] = LIBRARY_TABLE,
  charMorph: readonly CharMorphRow[] = CHARMORPH_CLEARANCE,
  fabricScans: readonly string[] = clearedFabricScans(),
): Violation | null {
  const charMorphKind = charMorphViolation(glb, charMorph);
  if (charMorphKind) return { path: glb, kind: charMorphKind };
  const lod = LOD_TIER.exec(glb);
  if (lod) {
    const manifest = join(glb, "../../manifest.json");
    if (!existsSync(manifest)) return { path: glb, kind: "missing-sidecar" };
    const catalog = JSON.parse(readFileSync(manifest, "utf8")) as {
      tiers?: Record<string, { sha256?: string }>;
      questTiers?: Record<string, { sha256?: string }>;
    };
    const recorded = (lod[3] ? catalog.questTiers : catalog.tiers)?.[lod[2] ?? ""]?.sha256;
    if (recorded !== sha256File(glb)) return { path: glb, kind: "sha-mismatch" };
    const kind = attributionViolation(glb, lod[1] ?? "", notice, table, fabricScans);
    return kind ? { path: glb, kind } : null;
  }
  const sidecar = glb.replace(/\.glb$/, ".provenance.json");
  if (!existsSync(sidecar)) return { path: glb, kind: "missing-sidecar" };
  let record: Record<string, unknown> = {};
  try {
    record = JSON.parse(readFileSync(sidecar, "utf8")) as Record<string, unknown>;
  } catch {
    return { path: glb, kind: "sha-mismatch" };
  }
  if (typeof record["outputSha256"] === "string" && record["outputSha256"] !== sha256File(glb)) {
    return { path: glb, kind: "sha-mismatch" };
  }
  const bodyId = glb.split("/").pop()?.replace(/\.glb$/, "") ?? glb;
  if (glb.includes("sketchfab-ccby")) {
    // Equipment credits are sidecar-derived (title, author and licence verbatim from the
    // download-time record, written by write-shipped-licence-notice.ts), not mesh-table
    // derived, so the garment mesh rule below does not apply to them. The page must name
    // the file, which is what reaches a learner who never fetches the mesh URL directly.
    if (!notice.includes(bodyId)) return { path: glb, kind: "missing-equipment-notice" };
    return null;
  }
  const kind = attributionViolation(glb, bodyId, notice, table, fabricScans);
  return kind ? { path: glb, kind } : null;
}

/** Tracked GLBs plus the store-held ones the manifest places under apps/ui-xr/public. */
export function shippedGlbs(): string[] {
  const tracked = runProgram("git", ["-c", "core.fsmonitor=false", "ls-files", "apps/ui-xr/public"], { cwd: REPO }).split("\n");
  const stored = loadManifest(REPO).entries.map((entry) => entry.path).filter((file) => file.startsWith("apps/ui-xr/public/"));
  return [...new Set([...tracked, ...stored])]
    .filter((file) => file.endsWith(".glb"))
    .map((file) => join(REPO, file))
    .sort((a, b) => Number(a > b) - Number(a < b));
}

function readGaps(): string[] {
  return readFileSync(GAPS_FILE, "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("licences:"));
}

/** Copy a GLB with its JSON chunk replaced; the binary chunk is kept byte for byte. */
function writeGlbWithJson(source: string, json: Record<string, unknown>, dest: string): void {
  const original = readFileSync(source);
  const jsonLength = original.readUInt32LE(12);
  const encoded = Buffer.from(JSON.stringify(json), "utf8");
  const pad = (4 - (encoded.length % 4)) % 4;
  const chunk = Buffer.concat([encoded, Buffer.alloc(pad, 0x20)]);
  const header = Buffer.alloc(20);
  original.copy(header, 0, 0, 20);
  header.writeUInt32LE(chunk.length, 12);
  header.writeUInt32LE(20 + chunk.length + (original.length - 20 - jsonLength), 8);
  writeFileSync(dest, Buffer.concat([header, chunk, original.subarray(20 + jsonLength)]));
}

/** A recorded copy of a GLB (sidecar sha re-pinned), so only the planted change differs. */
function writeRecordedCopy(source: string, json: Record<string, unknown>, dest: string): void {
  writeGlbWithJson(source, json, dest);
  const record = JSON.parse(readFileSync(source.replace(/\.glb$/, ".provenance.json"), "utf8")) as Rec;
  const bytes = readFileSync(dest);
  record["outputSha256"] = createHash("sha256").update(bytes).digest("hex");
  record["outputBytes"] = bytes.byteLength;
  writeFileSync(dest.replace(/\.glb$/, ".provenance.json"), JSON.stringify(record));
}

export const licencesCheck: Check = {
  name: "licences",
  risk: "An asset ships without its licence record or attribution.",
  run: async () => {
    const ctx = affectedContext();
    logMode("licences", "full", `repository-wide check always runs full${ctx.base ? ` (affected base=${ctx.base} does not narrow it)` : ""}`);
    const notice = readFileSync(NOTICE, "utf8");
    const gaps = new Set(readGaps());
    const live: string[] = [];
    for (const glb of shippedGlbs()) {
      const violation = checkOne(glb, notice);
      if (!violation) continue;
      const entry = `licences: ${glb.slice(REPO.length + 1)} ${violation.kind}`;
      live.push(entry);
      if (!gapCovers(entry, violation.kind, gaps)) {
        fail(`unrecorded licence violation: ${entry}`);
      }
    }
    const livePaths = new Set(live.map((entry) => entry.split(" ").slice(0, 3).join(" ")));
    for (const gap of gaps) {
      const key = gap.split(" ").slice(0, 3).join(" ");
      if (!livePaths.has(key) && !livePaths.has(gap)) fail(`stale known gap (fix or remove it): ${gap}`);
    }
    if (live.length > 0) console.log(`  licences: ${live.length} known gaps reported, 0 new violations`);
  },
  plant: async () => {
    // Planted breaks (PLAN Stage 1): a removed humanoid credit, equipment credit, and sidecar,
    // and a CharMorph body that reappears without a clearance row.
    const glbs = shippedGlbs();
    const humanoid = glbs.find((path) => path.endsWith("generated-humanoids/mpfb-peds-nurse-kevin.glb"));
    if (!humanoid) fail("plant fixture humanoid missing");
    const json = readGlbJson(humanoid);
    const asset = json["asset"] as Record<string, unknown>;
    if (typeof asset["copyright"] !== "string") fail("plant needs a humanoid that owes attribution");
    // (1) humanoid credit removed from a temp copy of the bytes (sidecar re-recorded, so only
    // the credit is what differs).
    const stripped = structuredClone(json);
    delete (stripped["asset"] as Record<string, unknown>)["copyright"];
    const dir = tmpDir("spine-licences-plant-");
    const copy = join(dir, "planted.glb");
    writeRecordedCopy(humanoid, stripped, copy);
    const notice = readFileSync(NOTICE, "utf8");
    const strippedViolation = checkOne(copy, notice);
    if (strippedViolation?.kind !== "missing-attribution") {
      fail(`removed humanoid credit was NOT caught (got ${strippedViolation?.kind ?? "none"})`);
    }
    // (2) equipment credit removed from the notice: with the credit present the rule passes,
    // without it the rule reports missing-equipment-notice.
    const equipment = glbs.find((path) => path.endsWith("medical-equipment/vitals-monitor-sketchfab-ccby.glb"));
    if (!equipment) fail("plant fixture equipment missing");
    const strippedNotice = notice
      .split("\n")
      .filter((line) => !line.includes("vitals-monitor-sketchfab-ccby"))
      .join("\n");
    if (strippedNotice.includes("vitals-monitor-sketchfab-ccby")) fail("plant cannot strip the equipment credit");
    if (checkOne(equipment, notice)?.kind === "missing-equipment-notice") {
      fail("equipment rule fires even with the credit present");
    }
    if (checkOne(equipment, strippedNotice)?.kind !== "missing-equipment-notice") {
      fail("removed equipment credit was NOT caught");
    }
    // (3) equipment sidecar removed in a temp copy.
    const sidecarGone = join(dir, "sidecar-gone.glb");
    writeFileSync(sidecarGone, readFileSync(equipment));
    if (checkOne(sidecarGone, notice)?.kind !== "missing-sidecar") {
      fail("removed equipment sidecar was NOT caught");
    }
    // (4) a CC-BY library garment with no row: the shipped child against the table without the
    // punkduck row must report unrecorded-component, not pass as owing nothing.
    const child = glbs.find((path) => path.endsWith("generated-humanoids/mpfb-peds-patient-child.glb"));
    if (!child) fail("plant fixture child missing");
    if (checkOne(child, notice) !== null) fail("the shipped child fails the unplanted rule");
    const withoutRow = LIBRARY_TABLE.filter((entry) => !entry.meshMatch.includes("female_tight_jeans"));
    if (checkOne(child, notice, withoutRow)?.kind !== "unrecorded-component") {
      fail("a library garment with no clearance row was NOT caught");
    }
    // (4b) a fabric scan with no cleared manifest row: the shipped child (cotton_jersey and
    // denim_fabric_03 images) against the cleared list minus cotton_jersey.
    const scans = clearedFabricScans();
    const childImages = namesOf(readGlbJson(child), "images").filter((name) => name.startsWith(FABRIC_IMAGE_PREFIX));
    if (childImages.length === 0) fail("plant fixture child carries no fabric image");
    const withoutScan = scans.filter((scan) => scan !== "cotton_jersey");
    if (checkOne(child, notice, LIBRARY_TABLE, CHARMORPH_CLEARANCE, withoutScan)?.kind !== "unrecorded-component") {
      fail("a fabric scan with no cleared manifest row was NOT caught");
    }
    // (5) the notice page loses the body's anchor.
    const unanchored = notice.replace('id="mpfb-peds-patient-child"', "");
    if (checkOne(child, unanchored)?.kind !== "missing-notice-anchor") {
      fail("a credited body whose notice anchor is missing was NOT caught");
    }
    // (6) a CharMorph body reappears: a recorded copy of the shipped child whose body mesh is
    // renamed to CharMorph's Reom export name, placed at a public candidate path. No clearance row
    // must report uncleared-charmorph, and a known-gaps line must not waive it.
    const charMorphJson = structuredClone(readGlbJson(child));
    const meshes = charMorphJson["meshes"] as Array<{ name?: string }>;
    if (!meshes[0]) fail("plant fixture child has no mesh");
    meshes[0].name = "Reom";
    const publicPath = "apps/ui-xr/public/xr-assets/humanoids/candidates/planted-reom-candidate.glb";
    const planted = join(dir, publicPath);
    mkdirSync(join(planted, ".."), { recursive: true });
    writeRecordedCopy(child, charMorphJson, planted);
    if (checkOne(child, notice) !== null) fail("the unrenamed child is reported as CharMorph");
    const reappeared = checkOne(planted, notice);
    if (reappeared?.kind !== UNCLEARED_CHARMORPH) {
      fail(`a CharMorph body with no clearance row was NOT caught (got ${reappeared?.kind ?? "none"})`);
    }
    const plantedEntry = `licences: ${publicPath} ${UNCLEARED_CHARMORPH}`;
    if (gapCovers(plantedEntry, UNCLEARED_CHARMORPH, [plantedEntry])) fail("a known-gaps line waived an uncleared CharMorph body");
    // With a clearance row and no credit in the bytes it owes attribution; with the credit it passes.
    const row = { path: publicPath, credit: "Reom (CharMorph), ComplexAce / Hope, CC BY" };
    if (checkOne(planted, notice, LIBRARY_TABLE, [row])?.kind !== "missing-attribution") {
      fail("a cleared CharMorph body without its credit was NOT caught");
    }
    const credited = structuredClone(charMorphJson);
    (credited["asset"] as Record<string, unknown>)["copyright"] = `Contains ${row.credit}.`;
    writeRecordedCopy(child, credited, planted);
    if (charMorphViolation(planted, [row]) !== null) {
      fail("a cleared and credited CharMorph body is still reported uncleared");
    }
  },
};
