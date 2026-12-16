import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  fail,
  glbMeshNames,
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
];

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
): string | null {
  const json = readGlbJson(glb);
  const names = glbMeshNames(json);
  if (unrecordedLibraryMesh(names, table)) return "unrecorded-component";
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
// manifest, which pins the tier's sha256, and carries the shipped <stem> GLB's credits.
const LOD_TIER = /\/generated-humanoids\/lod\/([^/]+)\/tiers\/(room|approach)\.glb$/;

function checkOne(glb: string, notice: string, table: readonly LibraryRow[] = LIBRARY_TABLE): Violation | null {
  const lod = LOD_TIER.exec(glb);
  if (lod) {
    const manifest = join(glb, "../../manifest.json");
    if (!existsSync(manifest)) return { path: glb, kind: "missing-sidecar" };
    const tiers = (JSON.parse(readFileSync(manifest, "utf8")) as { tiers?: Record<string, { sha256?: string }> }).tiers;
    if (tiers?.[lod[2] ?? ""]?.sha256 !== sha256File(glb)) return { path: glb, kind: "sha-mismatch" };
    const kind = attributionViolation(glb, lod[1] ?? "", notice, table);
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
  const kind = attributionViolation(glb, bodyId, notice, table);
  return kind ? { path: glb, kind } : null;
}

export function shippedGlbs(): string[] {
  return execFileSync("git", ["ls-files", "apps/ui-xr/public"], { cwd: REPO, encoding: "utf8" })
    .split("\n")
    .filter((file) => file.endsWith(".glb"))
    .map((file) => join(REPO, file))
    .sort();
}

function readGaps(): string[] {
  return readFileSync(GAPS_FILE, "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("licences:"));
}

export const licencesCheck: Check = {
  name: "licences",
  risk: "An asset ships without its licence record or attribution.",
  run: async () => {
    const notice = readFileSync(NOTICE, "utf8");
    const gaps = new Set(readGaps());
    const live: string[] = [];
    for (const glb of shippedGlbs()) {
      const violation = checkOne(glb, notice);
      if (!violation) continue;
      const entry = `licences: ${glb.slice(REPO.length + 1)} ${violation.kind}`;
      live.push(entry);
      if (![...gaps].some((gap) => gap === entry || gap.startsWith(`${entry} `))) {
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
    // Planted breaks (PLAN Stage 1): a removed humanoid credit, equipment credit, and sidecar.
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
    const original = readFileSync(humanoid);
    const jsonLength = original.readUInt32LE(12);
    const encoded = Buffer.from(JSON.stringify(stripped), "utf8");
    const pad = (4 - (encoded.length % 4)) % 4;
    const chunk = Buffer.concat([encoded, Buffer.alloc(pad, 0x20)]);
    const header = Buffer.alloc(20);
    original.copy(header, 0, 0, 20);
    header.writeUInt32LE(chunk.length, 12);
    header.writeUInt32LE(20 + chunk.length + (original.length - 20 - jsonLength), 8);
    writeFileSync(copy, Buffer.concat([header, chunk, original.subarray(20 + jsonLength)]));
    const sidecarCopy = copy.replace(/\.glb$/, ".provenance.json");
    const sidecarRecord = JSON.parse(readFileSync(humanoid.replace(/\.glb$/, ".provenance.json"), "utf8")) as Rec;
    const copyBytes = readFileSync(copy);
    sidecarRecord["outputSha256"] = createHash("sha256").update(copyBytes).digest("hex");
    sidecarRecord["outputBytes"] = copyBytes.byteLength;
    writeFileSync(sidecarCopy, JSON.stringify(sidecarRecord));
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
    // (5) the notice page loses the body's anchor.
    const unanchored = notice.replace('id="mpfb-peds-patient-child"', "");
    if (checkOne(child, unanchored)?.kind !== "missing-notice-anchor") {
      fail("a credited body whose notice anchor is missing was NOT caught");
    }
  },
};
