import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { ROOM_CHAIN_RECIPES, runRoomChain } from "@openclinxr/factory-stations/room-chain";
import { decodePng } from "../../evidence/decode-png.js";
import { writeRoomEvidencePoses } from "./derive-room-evidence-poses.js";

export const ROOM_PROMOTE_HELP = `Usage: pnpm factory:room:promote -- --environment <id> [--seed <n>] [--out-dir <dir>] [--publication-root <dir>] [--lighting-mood <mood>] [--finish-preset <preset>] [--no-cache] [--no-promote] [--width-m <m> --depth-m <m>] [--door-hinge-x-m <m> --door-width-m <m>] [--layout-refusal <sentence>]`;

const RUNTIME_PATHS: Record<string, { glb: string; rig: string; provenanceOut?: string }> = {
  ed_exam_bay_v1: { glb: "apps/ui-xr/public/xr-assets/environment/infinigen-ed-exam-bay.glb", rig: "apps/ui-xr/public/xr-assets/lighting/ed_exam_bay_v1.rig.json" },
  pediatric_urgent_care_bay_v1: { glb: "apps/ui-xr/public/xr-assets/environment/infinigen-pediatric-urgent-care-bay.glb", rig: "apps/ui-xr/public/xr-assets/lighting/pediatric_urgent_care_bay_v1.rig.json" },
  primary_care_clinic_room_v1: { glb: "apps/ui-xr/public/xr-assets/environment/infinigen-primary-care-clinic.glb", rig: "apps/ui-xr/public/xr-assets/lighting/primary_care_clinic_room_v1.rig.json" },
  ed_stroke_bay_v1: { glb: "apps/ui-xr/public/xr-assets/environment/infinigen-ed-stroke-bay.glb", rig: "apps/ui-xr/public/xr-assets/lighting/ed_stroke_bay_v1.rig.json" },
  adult_ed_abdominal_bay_v1: { glb: "apps/ui-xr/public/xr-assets/environment/infinigen-adult-ed-abdominal-bay.glb", rig: "apps/ui-xr/public/xr-assets/lighting/adult_ed_abdominal_bay_v1.rig.json" },
  telehealth_home_visit_v1: { glb: "apps/ui-xr/public/xr-assets/environment/infinigen-telehealth-home-visit.glb", rig: "apps/ui-xr/public/xr-assets/lighting/telehealth_home_visit_v1.rig.json" },
  behavioral_health_private_room_v1: { glb: "apps/ui-xr/public/xr-assets/environment/infinigen-behavioral-health-private.glb", rig: "apps/ui-xr/public/xr-assets/lighting/behavioral_health_private_room_v1.rig.json" },
  oncology_consult_room_v1: { glb: "apps/ui-xr/public/xr-assets/environment/infinigen-oncology-consult.glb", rig: "apps/ui-xr/public/xr-assets/lighting/oncology_consult_room_v1.rig.json" },
  urgent_care_clinic_room_v1: { glb: "apps/ui-xr/public/xr-assets/environment/infinigen-urgent-care-clinic.glb", rig: "apps/ui-xr/public/xr-assets/lighting/urgent_care_clinic_room_v1.rig.json" },
  surgical_ward_room_v1: { glb: "apps/ui-xr/public/xr-assets/environment/infinigen-surgical-ward.glb", rig: "apps/ui-xr/public/xr-assets/lighting/surgical_ward_room_v1.rig.json" },
  ob_triage_room_v1: { glb: "apps/ui-xr/public/xr-assets/environment/infinigen-ob-triage.glb", rig: "apps/ui-xr/public/xr-assets/lighting/ob_triage_room_v1.rig.json" },
  pediatric_fever_urgent_care_bay_v1: { glb: "apps/ui-xr/public/xr-assets/environment/infinigen-pediatric-fever-urgent-care.glb", rig: "apps/ui-xr/public/xr-assets/lighting/pediatric_fever_urgent_care_bay_v1.rig.json" },
  inpatient_ward_room_v1: {
    glb: "apps/ui-xr/public/xr-assets/environment/infinigen-inpatient-ward.glb",
    rig: "apps/ui-xr/public/xr-assets/lighting/inpatient_ward_room_v1.rig.json",
    provenanceOut: "docs/openclinxr/room-realism/floor-cast",
  },
  stepdown_room_v1: {
    glb: "apps/ui-xr/public/xr-assets/environment/infinigen-stepdown.glb",
    rig: "apps/ui-xr/public/xr-assets/lighting/stepdown_room_v1.rig.json",
  },
};

const digest = (file: string): string => createHash("sha256").update(readFileSync(file)).digest("hex");

type ParsedGlb = {
  json: Record<string, unknown>;
  views: Buffer[];
  imageViews: Set<number>;
};

function parseGlb(file: string): ParsedGlb {
  const bytes = readFileSync(file);
  if (bytes.subarray(0, 4).toString("ascii") !== "glTF") throw new Error(`${file} is not a GLB`);
  const jsonLength = bytes.readUInt32LE(12);
  const json = JSON.parse(bytes.subarray(20, 20 + jsonLength).toString("utf8")) as Record<string, unknown>;
  const binHeader = 20 + jsonLength;
  const binStart = binHeader + 8;
  const bufferViews = (json["bufferViews"] ?? []) as Array<{ byteOffset?: number; byteLength: number }>;
  const images = (json["images"] ?? []) as Array<{ bufferView?: number }>;
  return {
    json,
    views: bufferViews.map((view) => bytes.subarray(
      binStart + (view.byteOffset ?? 0),
      binStart + (view.byteOffset ?? 0) + view.byteLength,
    )),
    imageViews: new Set(images.flatMap((image) => image.bufferView === undefined ? [] : [image.bufferView])),
  };
}

function decodedRgbaEquivalent(left: Buffer, right: Buffer): boolean {
  const a = decodePng(left);
  const b = decodePng(right);
  if (a === null || b === null || a.w !== b.w || a.h !== b.h) return false;
  let oneLsbChannelDifferences = 0;
  for (const channel of ["r", "g", "b", "a"] as const) {
    for (let index = 0; index < a[channel].length; index += 1) {
      const delta = Math.abs((a[channel][index] ?? 0) - (b[channel][index] ?? 0));
      if (delta > 1) return false;
      if (delta === 1 && ++oneLsbChannelDifferences > 1) return false;
    }
  }
  return true;
}

/** True only when GLBs differ by PNG encoding/container offsets or one 1-LSB texture channel. */
export function roomGlbContentEqual(leftFile: string, rightFile: string): boolean {
  const left = parseGlb(leftFile);
  const right = parseGlb(rightFile);
  if (left.views.length !== right.views.length || left.imageViews.size !== right.imageViews.size) return false;
  const normalize = (parsed: ParsedGlb): string => {
    const json = structuredClone(parsed.json) as {
      bufferViews?: Array<{ byteOffset?: number; byteLength?: number }>;
      buffers?: Array<{ byteLength?: number }>;
    };
    for (const [index, view] of (json.bufferViews ?? []).entries()) {
      delete view.byteOffset;
      if (parsed.imageViews.has(index)) delete view.byteLength;
    }
    for (const buffer of json.buffers ?? []) delete buffer.byteLength;
    return JSON.stringify(json);
  };
  if (normalize(left) !== normalize(right)) return false;
  return left.views.every((view, index) => {
    const other = right.views[index];
    if (other === undefined) return false;
    if (view.equals(other)) return true;
    return left.imageViews.has(index) && right.imageViews.has(index) && decodedRgbaEquivalent(view, other);
  });
}

export function parseRoomPromoteArgs(args: readonly string[]): {
  environmentId: string;
  seed?: number;
  outDir: string;
  noCache: boolean;
  /** G2-5d: build into --out-dir only; never publish to the runtime paths. */
  noPromote?: boolean;
  publicationRoot?: string;
  lightingMood?: string;
  finishPreset?: string;
  /** LAY2: planned shell size/door from the room-layout plan (absent = recipe). */
  widthM?: number;
  depthM?: number;
  doorHingeX?: number;
  doorWidthM?: number;
  /** LAY2: a refused plan's own sentence; the build fails with it, unbuilt. */
  layoutRefusal?: string;
} {
  let environmentId = "";
  let seed: number | undefined;
  let outDir = ".openclinxr/evidence/ward-finish-chain";
  let noCache = false;
  let noPromote = false;
  let publicationRoot: string | undefined;
  let lightingMood: string | undefined;
  let finishPreset: string | undefined;
  let widthM: number | undefined;
  let depthM: number | undefined;
  let doorHingeX: number | undefined;
  let doorWidthM: number | undefined;
  let layoutRefusal: string | undefined;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--environment") environmentId = String(args[++i] ?? "");
    else if (args[i] === "--seed") seed = Number(args[++i]);
    else if (args[i] === "--out-dir") outDir = String(args[++i] ?? "");
    else if (args[i] === "--publication-root") publicationRoot = String(args[++i] ?? "");
    else if (args[i] === "--no-cache") noCache = true;
    else if (args[i] === "--no-promote") noPromote = true;
    else if (args[i] === "--lighting-mood") lightingMood = String(args[++i] ?? "");
    else if (args[i] === "--finish-preset") finishPreset = String(args[++i] ?? "");
    else if (args[i] === "--width-m") widthM = Number(args[++i]);
    else if (args[i] === "--depth-m") depthM = Number(args[++i]);
    else if (args[i] === "--door-hinge-x-m") doorHingeX = Number(args[++i]);
    else if (args[i] === "--door-width-m") doorWidthM = Number(args[++i]);
    else if (args[i] === "--layout-refusal") layoutRefusal = String(args[++i] ?? "");
  }
  if (!environmentId) throw new Error("--environment is required");
  if (seed !== undefined && !Number.isFinite(seed)) throw new Error("--seed must be finite");
  if (!outDir) throw new Error("--out-dir requires a directory");
  if (publicationRoot !== undefined && !publicationRoot) throw new Error("--publication-root requires a directory");
  for (const [flag, value] of [["--width-m", widthM], ["--depth-m", depthM], ["--door-hinge-x-m", doorHingeX], ["--door-width-m", doorWidthM]] as const) {
    if (value !== undefined && !Number.isFinite(value)) throw new Error(`${flag} must be finite`);
  }
  return {
    environmentId,
    ...(seed === undefined ? {} : { seed }),
    outDir,
    noCache,
    ...(noPromote ? { noPromote: true } : {}),
    ...(publicationRoot === undefined ? {} : { publicationRoot }),
    ...(lightingMood === undefined ? {} : { lightingMood }),
    ...(finishPreset === undefined ? {} : { finishPreset }),
    ...(widthM === undefined ? {} : { widthM }),
    ...(depthM === undefined ? {} : { depthM }),
    ...(doorHingeX === undefined ? {} : { doorHingeX }),
    ...(doorWidthM === undefined ? {} : { doorWidthM }),
    ...(layoutRefusal === undefined ? {} : { layoutRefusal }),
  };
}

export type PromoteRoomDependencies = {
  /** Generation step. Defaults to the real runRoomChain; tests inject shipped-byte copies. */
  readonly runChain?: typeof runRoomChain;
  /** Resolves the promoter script path. Defaults to process.cwd() (current CLI semantics). */
  readonly repositoryRoot?: string;
  /** All publication writes resolve under this root. Defaults to repositoryRoot, so passing only a fixture root can never publish to process.cwd(). */
  readonly publicationTargetRoot?: string;
};

export async function promoteRoom(args = process.argv.slice(2), dependencies: PromoteRoomDependencies = {}): Promise<void> {
  if (args.includes("--help") || args.includes("-h")) {
    process.stdout.write(`${ROOM_PROMOTE_HELP}\n`);
    return;
  }
  const { environmentId, seed: requestedSeed, outDir, noCache, noPromote, publicationRoot: cliPublicationRoot, lightingMood, finishPreset, widthM, depthM, doorHingeX, doorWidthM, layoutRefusal } = parseRoomPromoteArgs(args);
  const runChain = dependencies.runChain ?? runRoomChain;
  const repositoryRoot = path.resolve(dependencies.repositoryRoot ?? process.env["ROOM_PROMOTE_REPOSITORY_ROOT"] ?? process.cwd());
  const publicationTargetRoot = path.resolve(dependencies.publicationTargetRoot ?? cliPublicationRoot ?? process.env["ROOM_PROMOTE_PUBLICATION_ROOT"] ?? repositoryRoot);
  const resolveTarget = (relativePath: string): string => path.resolve(publicationTargetRoot, relativePath);
  const recipe = ROOM_CHAIN_RECIPES[environmentId as keyof typeof ROOM_CHAIN_RECIPES];
  const runtime = RUNTIME_PATHS[environmentId];
  if (recipe === undefined || runtime === undefined) throw new Error(`No promotable room-chain recipe for ${environmentId}`);
  const seed = requestedSeed ?? recipe.defaultSeed;
  const glbTarget = resolveTarget(runtime.glb);
  const rigTarget = resolveTarget(runtime.rig);
  const provenanceOutAbs = runtime.provenanceOut === undefined ? undefined : resolveTarget(runtime.provenanceOut);
  const before = Object.fromEntries([runtime.glb, runtime.rig].map((file) => [file, existsSync(resolveTarget(file)) ? digest(resolveTarget(file)) : null]));
  const chain = await runChain({
    environmentId,
    seed,
    outDir,
    noCache,
    ...(lightingMood === undefined ? {} : { lightingMood }),
    ...(finishPreset === undefined ? {} : { finishPreset }),
    ...(widthM === undefined ? {} : { widthM }),
    ...(depthM === undefined ? {} : { depthM }),
    ...(doorHingeX === undefined ? {} : { doorHingeX }),
    ...(doorWidthM === undefined ? {} : { doorWidthM }),
    ...(layoutRefusal === undefined ? {} : { layoutRefusal }),
  });
  // G2-5d: --no-promote (saved-case builds) writes only under --out-dir: no
  // runtime GLB/rig copies and no provenance publish. Evidence poses still
  // land in the out dir, derived from the chain GLB itself.
  const preservedShippedGlbContent = !noPromote && existsSync(glbTarget)
    && digest(chain.finalGlb) !== digest(glbTarget)
    && roomGlbContentEqual(chain.finalGlb, glbTarget);
  if (!noPromote && !preservedShippedGlbContent) {
    mkdirSync(path.dirname(glbTarget), { recursive: true });
    copyFileSync(chain.finalGlb, glbTarget);
  }
  if (!noPromote) {
    mkdirSync(path.dirname(rigTarget), { recursive: true });
    copyFileSync(chain.rigJson, rigTarget);
  }
  const evidencePosesPath = path.join(outDir, "room-evidence-poses.json");
  const evidencePoses = await writeRoomEvidencePoses(
    preservedShippedGlbContent ? glbTarget : chain.finalGlb,
    // LAY2: poses derive from the footprint/door this build actually used
    // (the plan's when planned), never the recipe's fixed values.
    { ...recipe, footprintMeters: chain.footprintMeters ?? recipe.footprintMeters, door: chain.door ?? recipe.door },
    evidencePosesPath,
  );
  if (!noPromote && runtime.provenanceOut !== undefined && !preservedShippedGlbContent) {
    execFileSync(process.execPath, [
      path.join(repositoryRoot, "node_modules", "tsx", "dist", "cli.mjs"),
      path.join(repositoryRoot, "tools/openclinxr/evidence/room-ward-finish-chain/ship-ward-provenance.ts"),
    ], {
      cwd: publicationTargetRoot,
      stdio: "inherit",
      env: { ...process.env, SHIP_WARD_OUT: process.env["SHIP_WARD_OUT"] ?? provenanceOutAbs!, SHIP_WARD_SEED: String(seed), SHIP_WARD_CHAIN_OUT: path.dirname(chain.finalGlb), SHIP_WARD_SOURCE_ROOT: repositoryRoot, SHIP_WARD_PUBLICATION_ROOT: publicationTargetRoot },
    });
  }
  const after = Object.fromEntries([runtime.glb, runtime.rig].map((file) => [file, existsSync(resolveTarget(file)) ? digest(resolveTarget(file)) : null]));
  const changed = Object.keys(after).filter((file) => before[file] !== after[file]);
  process.stdout.write(`${JSON.stringify({
    environmentId,
    seed,
    cache: chain.cache,
    before,
    after,
    changed,
    preservedShippedGlbContent,
    evidencePoses: {
      path: evidencePosesPath,
      sha256: digest(evidencePosesPath),
      sourceGlbSha256: evidencePoses.sourceGlbSha256,
      count: evidencePoses.poses.length,
      clearanceM: evidencePoses.clearanceM,
    },
  }, null, 2)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await promoteRoom();
}
