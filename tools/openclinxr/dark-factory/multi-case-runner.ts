/**
 * issue-288 — dark-factory multi-case chain runner.
 *
 * The D9 test is MULTIPLE cases: "the ability to take multiple cases and run them
 * through it and get a full experience at the end." #286 proved ONE case traverses
 * all eight stations deterministically but its per-stage runner scripts lived under
 * `.openclinxr/evidence/issue-286/` and never landed (git ls-files shows JSON/OBJ/PNG
 * outputs and no `.ts`). This module is the landed, reusable replacement: it takes a
 * scenario id, runs the same eight stations #286 defined plus the lip_sync
 * station (#608), and emits the same
 * station-table shape (`openclinxr.dark-factory-station-table.v1`).
 *
 * NO station is reimplemented and NO geometry is authored. Every station chains the
 * adopted implementation #286 recorded:
 *   1. case_to_actor_params  — tools/openclinxr/asset-pipeline/anny/orchestrate_character.py resolve_case_actor_params_with_source
 *                            (case-definition phenotype export when the case authors the actor, else the legacy
 *                            CASE_ACTOR_PRESETS row; the #601 seam — the gauge never reads the raw dict alone)
 *   2. body                  — tools/openclinxr/asset-pipeline/anny/generate_mesh.py build_source_body
 *   3. clothing              — tools/openclinxr/asset-pipeline/makeclothes/garment-selection-by-role.ts
 *   4. rigging               — tools/openclinxr/asset-pipeline/anny/automate_blender.py (via orchestrate_character.py)
 *   5. room                  — factory room-chain recipe when registered; parametric shell fallback otherwise
 *   6. equipment             — apps/ui-xr/src/station-equipment-builders.ts buildDeclaredEquipmentGeometry
 *   7. staging_placement     — packages/openclinxr/asset-registry/src/actor-placement.ts generatedActorPlacement
 *   8. render                — tools/openclinxr/evidence/ui-xr-environment-room-capture.ts captureStationEnvironmentRooms
 *   9. lip_sync              — runLipSync on a provided wavPath (fixture helper only behind OPENCLINXR_LIP_SYNC_FIXTURE=1)
 *  10. world_compile         — tools/openclinxr/factory/encounter-materialization-compile.ts compileEncounterMaterialization
 *                            (WCG compile driven by the chain: newest dated evidence JSON + chain stage-body/stage-rig
 *                            artifact hashes -> compileNodes with wouldInvoke/skippedBakers), then the planned-baker
 *                            invoker (tools/openclinxr/factory/invoke-planned-world-compile-bakers.ts) hands every
 *                            wouldInvoke === "blender" node to the chain's real baker runner (runChainWorldCompileBaker
 *                            -> orchestrate_character.py). Locked wardrobes stay skipped (lock skip survives
 *                            invocation).
 *
 * COUNTERWEIGHT (per issue-288): a station may be classified `deterministic` ONLY
 * with an on-disk artifact proving it ran; `not_run`, `absent` and `error` are
 * successful outcomes. The test asserts count(deterministic) == count(rows with
 * artifacts) per case.
 *
 * Re-runnable: the module is importable from tools/ and invoked by the evidence test
 * `tools/openclinxr/evidence/dark-factory/dark-factory-multi-case.test.ts`. It also runs standalone:
 *   pnpm exec tsx tools/openclinxr/dark-factory/multi-case-runner.ts --case <scenarioId>
 *   pnpm exec tsx tools/openclinxr/dark-factory/multi-case-runner.ts --all
 */

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { access, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { generatedActorPlacement } from "@openclinxr/asset-registry/actor-placement";
import type { EncounterRuntimeActorAsset } from "@openclinxr/asset-registry/runtime-bundles";
import { resolveScenarioActorCast } from "@openclinxr/asset-registry/runtime-bundles";
import {
  stationRunners,
  writeLipSyncFixtureWav,
} from "@openclinxr/factory-stations";
import { ROOM_CHAIN_RECIPES, runRoomChain } from "@openclinxr/room-building/room-chain";
import { authoredScenarioContentIdentity } from "@openclinxr/case-approval";
import { edChestPainScenarioV2 } from "@openclinxr/scenario-fixtures/ed-chest-pain";
import { scenarioBank } from "@openclinxr/scenario-fixtures/scenario-bank";
import type { Scenario } from "@openclinxr/shared-schemas";
import {
  type AssetLoadingContext,
  runtimeHumanoidVariantAssetPath,
} from "@openclinxr/xr-asset-loading";
import { resolveHumanoidVariantOrCastPath } from "@openclinxr/xr-scene";
import { buildDeclaredEquipmentGeometry, buildStationEnvironment } from "@openclinxr/xr-station";
import {
  resolveAnnyGarmentLayers,
  resolveHm08UpperGarment,
} from "../asset-pipeline/makeclothes/garment-selection-by-role.js";
import { type PortlessDevServer, spawnPortlessDevServer, stopPortlessDevServer } from "../evidence/lib/portless-server.js";
import { captureStationEnvironmentRooms } from "../evidence/ui-xr-environment-room-capture.js";
import {
  buildEncounterAssetGenerationQueueReport,
  buildEncounterAssetGenerationRequestForScenario,
} from "../factory/encounter-asset-generation-queue.js";
import {
  type CompilePlanNode,
  compileEncounterMaterialization,
} from "../factory/encounter-materialization-compile.js";
import * as plannedBakers from "../factory/invoke-planned-world-compile-bakers.js";
import { equipmentGeneratePayloadFromSpec } from "../factory/plan-equipment-would-invoke.js";
import { SCENE_CLOSURE_CASE_ID, sceneClosureCaseDocument } from "../factory/scene-closure-case-source.js";
import { runBlenderExec } from "./process-helpers.js";
import { classifyRenderCapture } from "./render-capture-classification.js";

const execFileAsync = promisify(execFile);

const HERE = path.dirname(fileURLToPath(import.meta.url));
/** Repo root (tools/openclinxr/dark-factory → repo root). */
export const REPO_ROOT = path.resolve(HERE, "..", "..", "..");
const ANNY_DIR = path.join(REPO_ROOT, "tools", "openclinxr", "asset-pipeline", "anny");
const GENERATE_MESH = path.join(ANNY_DIR, "generate_mesh.py");
const ORCHESTRATE = path.join(ANNY_DIR, "orchestrate_character.py");

/** Default evidence root for issue-288 artifacts. */
export const DEFAULT_EVIDENCE_DIR = path.join(REPO_ROOT, ".openclinxr", "evidence", "issue-288");
/** The single case #286 covered. */
export const COVERED_BY_286 = ["peds_asthma_parent_anxiety_v1"] as const;

/**
 * The inputs that decide station resolution, and therefore the only changes that can invalidate a
 * recorded frontier. The rollup records each one's sha256 so a later reader can tell whether the
 * numbers still describe the tree.
 *
 * A freshness rule written as "generatedAt must be recent" goes red on a quiet week and gets
 * deleted. A rule written as "the sha must be an ancestor of HEAD" fires on every unrelated commit —
 * the same disease. What actually invalidates this measurement is a change to the code that DECIDES
 * station resolution: the runner, and the module whose resolution order changed underneath it
 * (measured 2026-09-03: orchestrate_character.py's resolver seam moved the frontier past
 * case_to_actor_params for 14 of 15 cases, and the artifact could not say so).
 */
export const ROLLUP_DECIDING_INPUTS = [
  "tools/openclinxr/dark-factory/multi-case-runner.ts",
  "tools/openclinxr/asset-pipeline/anny/orchestrate_character.py",
] as const;

/**
 * The baker named on the learner-loaded peds patient sidecar. Not a station-resolution
 * input: a mismatch sets `stale` from `recipe.inputs`, and this path stays off
 * `ROLLUP_DECIDING_INPUTS`.
 */
export const LEARNER_BODY_MATERIALIZER =
  "tools/openclinxr/evidence/blender/materialize_mpfb_humanoid_candidate.py";

export const PEDS_ASTHMA_SCENARIO_ID = "peds_asthma_parent_anxiety_v1";
export const PEDS_PATIENT_ACTOR_ID = "patient_maya_johnson_v1";

/** Default peds cast: comparator branches skipped so resolution is the resolveCastPath fall-through. */
export function pedsAsthmaPatientFallThroughContext(): AssetLoadingContext {
  return {
    scenarioId: () => PEDS_ASTHMA_SCENARIO_ID,
    selectedHumanoidSourceComparator: () => null,
    runtimeActorRole: () => "patient",
    runtimePatientActorId: () => PEDS_PATIENT_ACTOR_ID,
    runtimeFamilyActorId: () => "parent_tara_johnson_v1",
    runtimeClinicalTeamActorId: () => "nurse_kevin_lee_v1",
    encounterBundle: () => ({}),
    resolveCastPath: (input: Parameters<typeof resolveHumanoidVariantOrCastPath>[0]) =>
      resolveHumanoidVariantOrCastPath(input),
  } as unknown as AssetLoadingContext;
}

export function pedsAsthmaPatientRuntimeGlb(): string {
  return runtimeHumanoidVariantAssetPath(
    pedsAsthmaPatientFallThroughContext(),
    PEDS_PATIENT_ACTOR_ID,
    "/not-the-cast-fallback.glb",
  );
}

/** Disk sidecar beside a `/generated-humanoids/…` or `/xr-assets/…` runtime GLB. */
export function provenanceSidecarBesideRuntimeGlb(runtimeGlb: string, repoRoot: string = REPO_ROOT): string {
  const publicRel = runtimeGlb.replace(/^\//, "");
  const glbOnDisk = path.join(repoRoot, "apps", "ui-xr", "public", publicRel);
  if (!glbOnDisk.endsWith(".glb")) {
    throw new Error(`runtime humanoid path is not a GLB: ${runtimeGlb}`);
  }
  return `${glbOnDisk.slice(0, -".glb".length)}.provenance.json`;
}

function learnerBodyRecipeDisagrees(repoRoot: string = REPO_ROOT): boolean {
  const sidecar = provenanceSidecarBesideRuntimeGlb(pedsAsthmaPatientRuntimeGlb(), repoRoot);
  let recorded: string | undefined;
  try {
    const doc = JSON.parse(readFileSync(sidecar, "utf8")) as {
      recipe?: { inputs?: Array<{ path?: string; sha256?: string }> };
    };
    recorded = doc.recipe?.inputs?.find((row) => row.path === LEARNER_BODY_MATERIALIZER)?.sha256;
  } catch {
    return true;
  }
  return recorded !== sha256OfInput(LEARNER_BODY_MATERIALIZER, repoRoot);
}

/** sha256 hex of a repo-root-relative deciding input. */
export function sha256OfInput(relPath: string, repoRoot: string = REPO_ROOT): string {
  return createHash("sha256").update(readFileSync(path.join(repoRoot, relPath))).digest("hex");
}

/** The deciding-input digests of the tree a run is about to measure. */
export function currentInputDigests(repoRoot: string = REPO_ROOT): Record<string, string> {
  return Object.fromEntries(ROLLUP_DECIDING_INPUTS.map((rel) => [rel, sha256OfInput(rel, repoRoot)]));
}

export const DARK_FACTORY_CHAIN_STATIONS = [
  "case_to_actor_params",
  "body",
  "clothing",
  "rigging",
  "room",
  "equipment",
  "staging_placement",
  "render",
  "lip_sync",
  "world_compile",
] as const;

export type DarkFactoryStationId = (typeof DARK_FACTORY_CHAIN_STATIONS)[number];
export type StationClassification = "deterministic" | "not_run" | "absent" | "error";

export type StationRow = {
  stationId: DarkFactoryStationId;
  stationName: string;
  classification: StationClassification;
  implementation: string;
  artifactPaths: string[];
  diagnosticArtifactPaths?: string[];
  notes: string[];
};

export type PipelineStationTable = {
  schemaVersion: "openclinxr.dark-factory-station-table.v1";
  caseId: string;
  chain: readonly DarkFactoryStationId[];
  generatedAt: string;
  runner: string;
  executionCommands: Record<string, string>;
  stations: StationRow[];
};

export type CaseFrontier = {
  caseId: string;
  fullyDeterministic: boolean;
  deterministicStationCount: number;
  /** First station (in chain order) that blocked completion (`error`/`not_run`). */
  firstNonDeterministicStation: DarkFactoryStationId | null;
  stoppedAtReason: string;
};

export type MultiCaseRollup = {
  schemaVersion: "openclinxr.dark-factory-multi-case-rollup.v1";
  generatedAt: string;
  runner: string;
  /**
   * sha256 (hex) of every deciding input at the moment this rollup was generated, so a later
   * reader can tell whether the numbers still describe the tree they were measured against.
   */
  measuredInputs: Record<string, string>;
  /**
   * Self-refusal: true when a deciding input has moved since this rollup was generated and no
   * re-run has cleared it. `stale: true` is an honest answer the contract permits; silence —
   * a rollup that cannot say its numbers no longer describe the tree — is the defect this
   * field exists to kill. A fresh run writes false.
   */
  stale: boolean;
  population: Array<{ caseId: string; coveredBy286: boolean }>;
  summary: {
    casesAttempted: number;
    casesFullyDeterministic: number;
    deterministicStationTotals: Partial<Record<DarkFactoryStationId, number>>;
    /** Where the non-complete cases stopped (first non-deterministic station). */
    frontierCounts: Partial<Record<DarkFactoryStationId, number>>;
    coverageNotes: string[];
  };
  cases: PipelineStationTable[];
};

export type SupersededRollupSnapshot = {
  generatedAt: string;
  casesFullyDeterministic: number;
  deterministicStationTotals: Partial<Record<DarkFactoryStationId, number>>;
  frontierCounts: Partial<Record<DarkFactoryStationId, number>>;
};

export type PreFixArtifact = {
  schemaVersion: "openclinxr.dark-factory-multi-case.pre-fix.v1";
  generatedAt: string;
  population: string[];
  populationSource: string;
  coveredBy286: string[];
  /** Headline figures of the rollup this run replaces, when one existed. */
  supersededRollup?: SupersededRollupSnapshot;
  notes: string[];
};

/**
 * Case lookup over the WHOLE shipped population PLUS the factory's authoring inputs.
 *
 * `scenarioBank` alone omits `ed_chest_pain_priority_v2` (a separate export that ships as a
 * bundle), which is exactly how a runner looking only at the bank mis-reports v2's room and
 * equipment as absent.
 *
 * It also omits every case that is AUTHORED rather than shipped, and that omission had the same
 * shape. `scene_closure_supine_bedside_v1` is authoring input under `tools/openclinxr/factory`; a
 * case the supported producer cannot resolve cannot be compiled by it, so the manifest would have
 * had no consumer but its own regression test. Resolving it HERE — inside the producer, in `tools`,
 * where authoring input belongs — is what gives it a compile path.
 *
 * This is NOT a runtime fixture lookup and must never become one: nothing under `packages/` or
 * `apps/` may import the manifest, and the runtime resolves this case through the persisted
 * `ScenarioCatalogPort` instead. It also does not enlarge `--all`: `enumerateCasePopulation` reads
 * shipped bundle directories on disk, so the authored case is reachable by `--case <id>` only,
 * until it ships a generated bundle of its own.
 */
export function findFixtureById(scenarioId: string): Scenario | undefined {
  if (edChestPainScenarioV2.scenarioId === scenarioId) return edChestPainScenarioV2;
  const shipped = scenarioBank.find((s) => s.scenarioId === scenarioId);
  if (shipped) return shipped;
  if (scenarioId === SCENE_CLOSURE_CASE_ID) return sceneClosureCaseDocument();
  return undefined;
}

export type RunCaseChainOptions = {
  /** Evidence root; per-case artifacts land under `<evidenceDir>/<caseId>/stage-<name>/`. */
  evidenceDir?: string;
  /** Shared portless dev-server URL for the render station (one server per batch). */
  renderServerUrl?: string;
  signal?: AbortSignal;
};

export type RunMultiCaseChainOptions = {
  evidenceDir?: string;
  /** Override the population enumeration (defaults to shipped bundles). */
  population?: string[];
  signal?: AbortSignal;
  /** Explicit owned file that may receive a second copy of the rollup. No publication by default. */
  publishRollupPath?: string;
};

/** IMPLEMENTATION lines (same adopted implementation #286 recorded). */
const IMPLEMENTATIONS: Record<DarkFactoryStationId, string> = {
  case_to_actor_params:
    "tools/openclinxr/asset-pipeline/anny/orchestrate_character.py:381 resolve_case_actor_params_with_source (case-definition phenotype export when authored, else legacy preset row; data-driven, no LLM)",
  body: "tools/openclinxr/asset-pipeline/anny/generate_mesh.py:394 build_source_body (deterministic parametric stub; real-Anny forward pass is a separate blocked path)",
  clothing:
    "tools/openclinxr/asset-pipeline/makeclothes/garment-selection-by-role.ts:76 ROLE_TO_GARMENT_LAYERS (deterministic role->layer map) + resolveHm08UpperGarment",
  rigging: "tools/openclinxr/asset-pipeline/anny/automate_blender.py:4620 main (Blender armature + auto weights; 23 bones, 25 morph targets) via orchestrate_character.py",
  room: "@openclinxr/room-building/room-chain runRoomChain for registered environments; apps/ui-xr station-environment buildStationEnvironment explicit parametric fallback",
  equipment: "apps/ui-xr/src/station-equipment-builders.ts:417 buildDeclaredEquipmentGeometry (parametric equipment builders)",
  staging_placement:
    "packages/openclinxr/asset-registry/src/actor-placement.ts:24 generatedActorPlacement (deterministic scene-manifest placement; slotKind/position/posture per cast role)",
  render:
    "tools/openclinxr/evidence/ui-xr-environment-room-capture.ts:613 captureStationEnvironmentRooms (room-capture path shared with spawnPortlessDevServer captures)",
  lip_sync:
    "multi-case-runner.ts runLipSyncStation (provided wavPath -> rhubarb 1.14.0 --exportFormat json; fixture helper only behind OPENCLINXR_LIP_SYNC_FIXTURE=1; else Kokoro build-time speech-synth with case-actor voice)",
  world_compile:
    "tools/openclinxr/factory/encounter-materialization-compile.ts:168 compileEncounterMaterialization (WCG compile runner: compileNodes + wouldInvoke/skippedBakers) + tools/openclinxr/factory/invoke-planned-world-compile-bakers.ts planned-baker invocation (hands wouldInvoke === \"blender\" nodes to runChainWorldCompileBaker -> orchestrate_character.py; locked wardrobes stay skipped)",
};

const STATION_NAMES: Record<DarkFactoryStationId, string> = {
  case_to_actor_params: "case -> actor params",
  body: "body",
  clothing: "clothing",
  rigging: "rigging",
  room: "room",
  equipment: "equipment",
  staging_placement: "staging / placement",
  render: "render",
  lip_sync: "lip sync",
  world_compile: "world compile",
};

/* ------------------------------------------------------------------ */
/* Population                                                          */
/* ------------------------------------------------------------------ */

/** Read the shipped station bundle dirs (tracked) and enumerate scenario ids. */
export async function enumerateCasePopulation(repoRoot: string = REPO_ROOT): Promise<string[]> {
  const generatedDir = path.join(repoRoot, "apps", "ui-xr", "public", "xr-assets", "generated");
  let entries: string[] = [];
  try {
    entries = await readdir(generatedDir);
  } catch {
    entries = [];
  }
  const ids: string[] = [];
  for (const entry of entries.sort()) {
    if (entry.startsWith(".")) continue;
    const bundlePath = path.join(generatedDir, entry, "learner-runtime-bundle.v1.json");
    try {
      const raw = await readFile(bundlePath, "utf8");
      const bundle = JSON.parse(raw) as { scenarioId?: string };
      if (typeof bundle.scenarioId === "string" && bundle.scenarioId.length > 0) {
        ids.push(bundle.scenarioId);
      }
    } catch {
      // Not a shipped bundle dir; skip.
    }
  }
  return ids;
}

/* ------------------------------------------------------------------ */
/* Python subprocess helpers                                           */
/* ------------------------------------------------------------------ */

async function runPython(script: string, args: string[], cwd: string, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted(); const { stdout } = await execFileAsync("python3", [script, ...args], { cwd, maxBuffer: 64 * 1024 * 1024, signal });
  return stdout;
}

/**
 * Dump the resolvable case-actor entry set for a case id (params included).
 * Resolution goes through the #601 seam (`allowed_case_actor_preset_ids` +
 * `resolve_case_actor_params_with_source`): the case-definition phenotype
 * export when the case authors the actor (issue-650 — the case is the source
 * of its actors), else the legacy CASE_ACTOR_PRESETS row; KeyError (#276) when
 * neither. Same fixture-first order as the generator seam; the runner no
 * longer inverts it (issue #0).
 */
async function dumpCasePresets(caseId: string, cwd: string, signal?: AbortSignal): Promise<Record<string, PresetEntry>> {
  const snippet = [
    "import sys, json",
    "sys.path.insert(0, 'tools/openclinxr/asset-pipeline/anny')",
    "from orchestrate_character import CASE_ACTOR_PRESETS, PHENOTYPE_SOURCE_CASE_DEFINITION",
    "from orchestrate_character import allowed_case_actor_preset_ids, params_from_case_definition, resolve_case_actor_params_with_source",
    "case_id = sys.argv[1]",
    "out = {}",
    "for preset_id in allowed_case_actor_preset_ids():",
    "    cid, actor_id = preset_id.split(':', 1)",
    "    if cid != case_id:",
    "        continue",
    "    try:",
    "        params, source = resolve_case_actor_params_with_source(cid, actor_id)",
    "    except KeyError:",
    "        continue",
    "    if source == PHENOTYPE_SOURCE_CASE_DEFINITION:",
    "        fixture = params_from_case_definition(cid, actor_id)",
    "        actor_role, output_name = fixture[1], fixture[2]",
    "    else:",
    "        actor_role = CASE_ACTOR_PRESETS[preset_id]['actor_role']",
    "        output_name = CASE_ACTOR_PRESETS[preset_id]['output_name']",
    "    out[preset_id] = {'case_id': cid, 'actor_id': actor_id, 'actor_role': actor_role, 'output_name': output_name, 'params': params}",
    "print(json.dumps(out, default=str))",
  ].join("\n");
  const stdout = await runPython("-c", [snippet, caseId], cwd, signal);
  const parsed = JSON.parse(stdout) as Record<string, PresetEntry>;
  return parsed;
}

/**
 * List resolvable case-actor ids once and memoize: allowed ids = legacy
 * CASE_ACTOR_PRESETS rows UNION committed phenotype-export entries with
 * authored phenotype — the #601 seam (`allowed_case_actor_preset_ids`), not
 * the raw dict alone. Each id resolves fixture-first through
 * `resolve_case_actor_params_with_source` (issue-653), so a case the resolver
 * can materialize is visible to the gauge (issue #607).
 */
let listPresetsCache: Record<string, { case_id: string; actor_id: string; actor_role: string; output_name: string }> | null = null;
async function listPresets(): Promise<Record<string, { case_id: string; actor_id: string; actor_role: string; output_name: string }>> {
  if (listPresetsCache !== null) return listPresetsCache;
  const snippet = [
    "import sys, json",
    "sys.path.insert(0, 'tools/openclinxr/asset-pipeline/anny')",
    "from orchestrate_character import CASE_ACTOR_PRESETS, PHENOTYPE_SOURCE_CASE_DEFINITION",
    "from orchestrate_character import allowed_case_actor_preset_ids, params_from_case_definition, resolve_case_actor_params_with_source",
    "out = {}",
    "for preset_id in allowed_case_actor_preset_ids():",
    "    case_id, actor_id = preset_id.split(':', 1)",
    "    try:",
    "        _, source = resolve_case_actor_params_with_source(case_id, actor_id)",
    "    except KeyError:",
    "        continue",
    "    if source == PHENOTYPE_SOURCE_CASE_DEFINITION:",
    "        fixture = params_from_case_definition(case_id, actor_id)",
    "        actor_role, output_name = fixture[1], fixture[2]",
    "    else:",
    "        actor_role = CASE_ACTOR_PRESETS[preset_id]['actor_role']",
    "        output_name = CASE_ACTOR_PRESETS[preset_id]['output_name']",
    "    out[preset_id] = {'case_id': case_id, 'actor_id': actor_id, 'actor_role': actor_role, 'output_name': output_name}",
    "print(json.dumps(out, default=str))",
  ].join("\n");
  const stdout = await runPython("-c", [snippet], REPO_ROOT);
  listPresetsCache = JSON.parse(stdout) as Record<string, { case_id: string; actor_id: string; actor_role: string; output_name: string }>;
  return listPresetsCache;
}

type PresetEntry = {
  case_id: string;
  actor_id: string;
  actor_role: string;
  output_name: string;
  params: Record<string, unknown>;
};

/** Case ids that have a CASE_ACTOR_PRESETS entry. */
export async function caseIdsWithPresets(): Promise<string[]> {
  const presets = await listPresets();
  const ids = new Set<string>();
  for (const p of Object.values(presets)) ids.add(p.case_id);
  return [...ids].sort((a, b) => Number(a > b) - Number(a < b));
}

/* ------------------------------------------------------------------ */
/* Station runners                                                     */
/* ------------------------------------------------------------------ */

type StationRun = {
  row: StationRow;
};

function makeRow(
  stationId: DarkFactoryStationId,
  classification: StationClassification,
  artifactPaths: string[],
  notes: string[],
): StationRow {
  return {
    stationId,
    stationName: STATION_NAMES[stationId],
    classification,
    implementation: IMPLEMENTATIONS[stationId],
    artifactPaths,
    notes,
  };
}

async function existsPath(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

/** Station 1: case -> actor params (CASE_ACTOR_PRESETS). */
async function runCaseToActorParams(
  caseId: string,
  stageDir: string,
  cwd: string,
): Promise<StationRun> {
  const presets = await dumpCasePresets(caseId, cwd);
  if (Object.keys(presets).length === 0) {
    const available = await caseIdsWithPresets();
    return {
      row: makeRow("case_to_actor_params", "not_run", [], [
        `Neither the case definition (scenario fixture phenotype export, issue-291) nor CASE_ACTOR_PRESETS (orchestrate_character.py:203) carries a phenotype for ${caseId}; the data-driven maps only cover ${available.join(", ")}.`,
        "issue-291 gave the case definition a phenotype home; cases that do not author one are refused by the generator (REFUSE, no generic-adult default #276), so no case->actor params exist to materialize for this case.",
      ]),
    };
  }
  await mkdir(stageDir, { recursive: true });
  const presetsSummary = Object.fromEntries(
    Object.entries(presets).map(([id, p]) => [id, {
      case_id: p.case_id,
      actor_id: p.actor_id,
      actor_role: p.actor_role,
      output_name: p.output_name,
    }]),
  );
  const presetsPath = path.join(stageDir, "presets.json");
  const resolutionPath = path.join(stageDir, "case-actor-preset.json");
  await writeFile(presetsPath, `${JSON.stringify({
    schemaVersion: "openclinxr.dark-factory.station-case-params.v1",
    station: "case_to_actor_params",
    caseId,
    presets: presetsSummary,
  }, null, 2)}\n`, "utf8");
  await writeFile(resolutionPath, `${JSON.stringify({
    schemaVersion: "openclinxr.dark-factory.station-case-params.v1",
    station: "case_to_actor_params",
    caseId,
    resolvedActorCount: Object.keys(presets).length,
    actorIds: Object.values(presets).map((p) => p.actor_id),
    notes: ["Resolved case-actor params in-process via the #601 seam (resolve_case_actor_params_with_source): case-definition phenotype export when the case authors the actor, else the legacy preset row (issue-650). The gauge no longer reads CASE_ACTOR_PRESETS as the source of truth."],
  }, null, 2)}\n`, "utf8");
  return {
    row: makeRow("case_to_actor_params", "deterministic", [
      relStage(stageDir, "presets.json"),
      relStage(stageDir, "case-actor-preset.json"),
    ], [
      `Resolved ${Object.keys(presets).length} case-actor presets in-process for ${caseId}.`,
    ]),
  };
}

/** Station 2: body (generate_mesh.py build_source_body). */
async function runBodyStage(
  caseId: string,
  stageDir: string,
  cwd: string,
  signal?: AbortSignal,
): Promise<StationRun> {
  const presets = await dumpCasePresets(caseId, cwd, signal);
  if (Object.keys(presets).length === 0) {
    return {
      row: makeRow("body", "not_run", [], [
        `No case-actor preset and no case-definition phenotype for ${caseId}; generate_mesh.py build_source_body requires authored phenotype (age/body_profile/phenotype) that does not exist for this case (issue-291: the generator REFUSES rather than defaulting to a generic adult).`,
      ]),
    };
  }
  await mkdir(stageDir, { recursive: true });
  const artifactPaths: string[] = [];
  const notes: string[] = [];
  const failures: string[] = [];
  for (const [presetId, preset] of Object.entries(presets)) {
    const base = preset.output_name.replace(/\.glb$/u, "");
    const objPath = path.join(stageDir, `${base}.obj`);
    const manifestPath = path.join(stageDir, `${base}-manifest.json`);
    try {
      const paramsJson = JSON.stringify(preset.params);
      await runBlenderExec(`dark-factory body ${presetId}`, [GENERATE_MESH, "--params", paramsJson, "--output", objPath, "--manifest", manifestPath], cwd, signal);
      // Verify the outputs actually landed — never trust the exit code alone.
      const objExists = await existsPath(objPath);
      const manifestExists = await existsPath(manifestPath);
      if (!objExists || !manifestExists) {
        failures.push(`${presetId}: generate_mesh.py exited 0 but produced no OBJ/manifest on disk (obj=${objExists} manifest=${manifestExists})`);
        continue;
      }
      artifactPaths.push(relStage(stageDir, `${base}.obj`), relStage(stageDir, `${base}-manifest.json`));
      notes.push(`${presetId}: body OBJ + manifest written (deterministic parametric stub).`);
    } catch (err) {
      failures.push(`${presetId}: ${errMessage(err)}`);
    }
  }
  if (failures.length > 0) {
    return {
      row: makeRow("body", "error", [], [
        ...notes,
        ...failures.map((f) => `FAILURE: ${f}`),
      ]),
    };
  }
  /**
   * READ the manifest; do not assert the sub-path.
   *
   * MEASURED 2026-08-24: this note was an UNCONDITIONAL hard-coded string claiming
   * `generator_mode=stub, uses_real_anny_forward_pass=false` — and it even claimed to be "verified by
   * reading the manifest generator_mode field". It read nothing. All 33 body manifests on disk say
   * `generator_mode=real_anny_local_forward_pass` with `uses_real_anny_forward_pass=true`, written
   * BEFORE the rollup that contradicted them.
   *
   * The direction matters: this understated the factory. A hard-coded GAP note makes real capability
   * look absent, which is how a working sub-path gets rebuilt by someone reading the rollup. A claim
   * that names its own evidence source and does not read it is worse than no claim.
   */
  const modes = new Set<string>();
  for (const rel of artifactPaths.filter((a) => a.endsWith("-manifest.json"))) {
    try {
      const m = JSON.parse(await readFile(path.join(cwd, rel), "utf8")) as Record<string, unknown>;
      const mode = m["generator_mode"];
      if (typeof mode === "string") modes.add(mode);
    } catch { modes.add("unreadable"); }
  }
  const observed = [...modes].sort((a, b) => Number(a > b) - Number(a < b));
  notes.push(
    observed.length === 0
      ? "generator_mode: NOT DETERMINED — no manifest was readable, so the sub-path is unmeasured rather than absent"
      : `generator_mode (read from ${artifactPaths.filter((a) => a.endsWith("-manifest.json")).length} manifest(s)): ${observed.join(", ")}`,
  );
  return { row: makeRow("body", "deterministic", artifactPaths, notes) };
}

/** Station 3: clothing (garment-selection-by-role.ts). */
async function runClothingStage(caseId: string, stageDir: string): Promise<StationRun> {
  const cast = resolveScenarioActorCast(caseId);
  if (cast.length === 0) {
    return {
      row: makeRow("clothing", "absent", [], [
        `No humanoid cast roles for ${caseId}; nothing to select garments for.`,
      ]),
    };
  }
  await mkdir(stageDir, { recursive: true });
  const roles = [...new Set(cast.map((c) => c.role))].sort((a, b) => Number(a > b) - Number(a < b));
  const rows = roles.map((role) => {
    const layers = resolveAnnyGarmentLayers(role);
    const spec = resolveHm08UpperGarment(role);
    return {
      role,
      garmentLayers: layers,
      hm08GarmentId: spec.garmentId,
      hm08GarmentKind: spec.kind,
      meshNamePrefix: spec.meshNamePrefix,
    };
  });
  const artifactPath = path.join(stageDir, "garment-selection.json");
  await writeFile(artifactPath, `${JSON.stringify({
    schemaVersion: "openclinxr.dark-factory.station-clothing.v1",
    station: "clothing",
    implementation: IMPLEMENTATIONS.clothing,
    caseId,
    fallbackGarmentId: "wojackowl_scrubs_shirt_hm08",
    coverShellId: "openclinxr_hm08_upper_cover_shell",
    rows,
  }, null, 2)}\n`, "utf8");
  const notes = [
    `Selection ran in-process for the ${caseId} cast roles (${roles.join(", ")}); rows written to garment-selection.json.`,
  ];
  const presetCase = Object.keys(await dumpCasePresets(caseId, REPO_ROOT)).length > 0;
  if (presetCase) {
    notes.push(
      "Cover-shell embed ran inside the rigging station (automate_blender.py apply_role_clothing_material_regions); see the rigging report artifact.",
    );
  } else {
    notes.push(
      "GAP: the embed/fit half (apply_role_clothing_material_regions cover-shell / MakeClothes .mhclo fit) runs inside the rigging station and is not_run for this case — no case-actor preset means no body to embed against.",
    );
  }
  return { row: makeRow("clothing", "deterministic", [relStage(stageDir, "garment-selection.json")], notes) };
}

/** Station 4: rigging (automate_blender.py via orchestrate_character.py). */
async function runRiggingStage(
  caseId: string,
  stageDir: string,
  cwd: string,
  signal?: AbortSignal,
): Promise<StationRun> {
  const presets = await dumpCasePresets(caseId, cwd, signal);
  if (Object.keys(presets).length === 0) {
    return {
      row: makeRow("rigging", "not_run", [], [
        `No case-actor preset for ${caseId}; automate_blender.py rigging requires a generated body which does not exist for this case.`,
      ]),
    };
  }
  await mkdir(stageDir, { recursive: true });
  const artifactPaths: string[] = [];
  const notes: string[] = [];
  const failures: string[] = [];
  for (const [presetId, preset] of Object.entries(presets)) {
    const glbPath = path.join(stageDir, preset.output_name);
    const base = preset.output_name.replace(/\.glb$/u, "");
    const reportPath = path.join(stageDir, `${base}_rigging_report.json`);
    try {
      await runBlenderExec(`dark-factory rigging ${presetId}`, [ORCHESTRATE, "--case-actor-preset", presetId, "--output-glb", glbPath], cwd, signal);
      // orchestrate_character.py exits 0 even when the Blender stage fails to
      // write the GLB (measured: parent_tara_johnson_v1 open_cardigan shell too
      // sparse → RuntimeError inside automate_blender, swallowed, no GLB). The
      // exit code is NOT evidence the rigging ran — the file is.
      const glbExists = await existsPath(glbPath);
      const reportExists = await existsPath(reportPath);
      if (!glbExists || !reportExists) {
        failures.push(
          `${presetId}: orchestrate_character.py exited 0 but produced no GLB/rigging report (glb=${glbExists} report=${reportExists}); Blender-stage failure is swallowed by the station and must be named, not trusted`,
        );
        continue;
      }
      artifactPaths.push(
        relStage(stageDir, preset.output_name),
        relStage(stageDir, `${base}_rigging_report.json`),
        relStage(stageDir, `${base}.provenance.json`),
        relStage(stageDir, `${base}.bundle.json`),
      );
      notes.push(`${presetId}: GLB + rigging report + provenance + bundle written (headless Blender, canonical 23-bone skeleton).`);
    } catch (err) {
      failures.push(`${presetId}: ${errMessage(err)}`);
    }
  }
  if (failures.length > 0) {
    return {
      row: makeRow("rigging", "error", [], [
        ...notes,
        ...failures.map((f) => `FAILURE: ${f}`),
        `Station ran partially: ${artifactPaths.length === 0 ? "no complete actor outputs" : `${artifactPaths.length / 4} of ${Object.keys(presets).length} actors produced the full glb+report+provenance+bundle set`}. Not fixed per issue-288 scope (do not fix a station found broken; name it).`,
      ]),
    };
  }
  notes.push(
    "GAP: the MakeClothes `.mhclo` fit stage (fit_stage.py / body_param_stage.py) is not_run — the gitignored staging `.mhclo` assets are absent from worktrees by design; the garment embed ran through the phenotype-derived cover-shell path inside automate_blender.py.",
  );
  return { row: makeRow("rigging", "deterministic", artifactPaths, notes) };
}

type ScenarioWithRoomSeed = Scenario & {
  seed?: number;
  environment?: Scenario["environment"] & { seed?: number };
};

/** D13: use an authored case/environment seed, otherwise the recipe's recorded deterministic default. */
export function roomChainSeedForScenario(scenario: Scenario, defaultSeed: number): number {
  const seeded = scenario as ScenarioWithRoomSeed;
  const candidate = seeded.environment?.seed ?? seeded.seed;
  return typeof candidate === "number" && Number.isFinite(candidate) ? candidate : defaultSeed;
}

/** Station 5: registered room chain, with an explicit parametric fallback. */
type RoomStageDependencies = {
  readonly runChain?: typeof runRoomChain;
  /** Recipe registry lookup. Defaults to the actual ROOM_CHAIN_RECIPES; tests inject an absent registry to exercise the parametric fallback without provider work. */
  readonly recipes?: Readonly<Partial<typeof ROOM_CHAIN_RECIPES>>;
};

export async function runRoomStage(
  caseId: string,
  stageDir: string,
  dependencies: RoomStageDependencies = {},
): Promise<StationRun> {
  const scenario = findFixtureById(caseId);
  const environmentId = scenario?.environment?.environmentId ?? "";
  if (!environmentId) {
    return {
      row: makeRow("room", "absent", [], [
        `Scenario ${caseId} has no environmentId in the scenario fixture; nothing to build.`,
      ]),
    };
  }
  await mkdir(stageDir, { recursive: true });
  const registry: Readonly<Partial<typeof ROOM_CHAIN_RECIPES>> = dependencies.recipes ?? ROOM_CHAIN_RECIPES;
  const recipe = registry[environmentId as keyof typeof ROOM_CHAIN_RECIPES];
  if (recipe !== undefined && scenario !== undefined) {
    const seed = roomChainSeedForScenario(scenario, recipe.defaultSeed);
    const chain = await (dependencies.runChain ?? runRoomChain)({ environmentId, seed, outDir: stageDir });
    const artifactPath = path.join(stageDir, "room-chain-output.json");
    await writeFile(artifactPath, `${JSON.stringify({
      schemaVersion: "openclinxr.dark-factory.station-room.v2",
      station: "room",
      implementation: IMPLEMENTATIONS.room,
      roomSource: "room-chain",
      environmentId,
      seed,
      seedSource: seed === recipe.defaultSeed ? "recipe-default" : "scenario",
      stageCache: chain.cache,
      stageCacheKeys: chain.stageKeys,
      outputGlb: relStage(stageDir, path.basename(chain.finalGlb)),
      outputGlbSha256: chain.glbSha256,
      lightingRig: relStage(stageDir, path.basename(chain.rigJson)),
      lightingRigSha256: chain.rigSha256,
    }, null, 2)}\n`, "utf8");
    return {
      row: makeRow("room", "deterministic", [
        relStage(stageDir, "room-chain-output.json"),
        relStage(stageDir, path.basename(chain.finalGlb)),
        relStage(stageDir, path.basename(chain.rigJson)),
      ], [
        `RAN room-chain for ${environmentId} seed=${seed}: glb sha256=${chain.glbSha256}; cache ${Object.entries(chain.cache).map(([stage, status]) => `${stage}=${(status as { hit: boolean }).hit ? "hit" : "miss"}`).join(", ")}.`,
      ]),
    };
  }
  const shell = buildStationEnvironment({ environmentId });
  const children = (shell.children ?? []).map((child) => ({
    name: child.name,
    type: child.type,
    childCount: child.children?.length ?? 0,
  }));
  const ud = shell.userData as Record<string, unknown>;
  const fixtureSlots = (Array.isArray(ud["fixtureSlots"]) ? ud["fixtureSlots"] : []) as unknown[];
  const artifactPath = path.join(stageDir, "room-shell.json");
  await writeFile(artifactPath, `${JSON.stringify({
    schemaVersion: "openclinxr.dark-factory.station-room.v1",
    station: "room",
    implementation: IMPLEMENTATIONS.room,
    roomSource: "parametric",
    environmentId,
    shellName: shell.name,
    shellUserData: {
      environmentId: ud["environmentId"],
      environmentDescriptorId: ud["environmentDescriptorId"],
      floorColor: ud["floorColor"],
      roomDepthMeters: ud["roomDepthMeters"],
      roomWidthMeters: ud["roomWidthMeters"],
      roomHeightMeters: ud["roomHeightMeters"],
      environmentFallbackActive: ud["environmentFallbackActive"] ?? false,
      environmentFallbackReason: ud["environmentFallbackReason"] ?? "",
      fixtureSlotCount: fixtureSlots.length,
    },
    childCount: children.length,
    children,
  }, null, 2)}\n`, "utf8");
  return {
    row: makeRow("room", "deterministic", [relStage(stageDir, "room-shell.json")], [
      `RAN explicit parametric fallback for ${environmentId}: ${children.length} child nodes, environmentId stamped in userData.`,
    ]),
  };
}

/** Station 6: equipment (buildDeclaredEquipmentGeometry). */
async function runEquipmentStage(caseId: string, stageDir: string): Promise<StationRun> {
  const scenario = findFixtureById(caseId);
  const declared = (scenario?.assetNeeds ?? [])
    .filter((n) => n.assetType === "equipment")
    .map((n) => n.assetId);
  if (declared.length === 0) {
    return {
      row: makeRow("equipment", "absent", [], [
        `Scenario ${caseId} declares no equipment in assetNeeds (${scenario ? "verified from the scenario fixture" : "no fixture found"}); nothing to build.`,
      ]),
    };
  }
  await mkdir(stageDir, { recursive: true });
  const rows = declared.map((equipmentId) => {
    let meshCount = 0;
    const meshNames: string[] = [];
    let userData: Record<string, unknown> = {};
    let error: string | null = null;
    try {
      const group = buildDeclaredEquipmentGeometry(equipmentId);
      meshCount = group.children?.length ?? 0;
      meshNames.push(group.name);
      for (const child of group.children ?? []) meshNames.push(child.name);
      userData = { ...(group.userData as Record<string, unknown>) };
    } catch (err) {
      error = errMessage(err);
    }
    return { equipmentId, status: error ? "error" : "ran", meshCount, meshNames, userData, error };
  });
  const artifactPath = path.join(stageDir, "equipment-geometry.json");
  await writeFile(artifactPath, `${JSON.stringify({
    schemaVersion: "openclinxr.dark-factory.station-equipment.v1",
    station: "equipment",
    implementation: IMPLEMENTATIONS.equipment,
    caseId,
    rows,
  }, null, 2)}\n`, "utf8");
  const failed = rows.filter((r) => r.status === "error");
  if (failed.length > 0) {
    return {
      row: makeRow("equipment", "error", [relStage(stageDir, "equipment-geometry.json")], [
        `${failed.length}/${rows.length} declared equipment ids failed to build: ${failed.map((f) => `${f.equipmentId}: ${f.error}`).join("; ")}`,
      ]),
    };
  }
  return {
    row: makeRow("equipment", "deterministic", [relStage(stageDir, "equipment-geometry.json")], [
      `RAN in-process for the ${caseId} declared equipment ids (${declared.length}/${declared.length} built, 0 errors).`,
      "GAP note: real-GLB substitution for some ids resolves to gitignored generated GLBs and was not exercised; the parametric builders ran here.",
    ]),
  };
}

/** Station 7: staging / placement (generatedActorPlacement). */
export async function runPlacementStage(caseId: string, stageDir: string): Promise<StationRun> {
  const cast = resolveScenarioActorCast(caseId);
  if (cast.length === 0) {
    return {
      row: makeRow("staging_placement", "absent", [], [
        `No cast entries for ${caseId}; nothing to place.`,
      ]),
    };
  }
  await mkdir(stageDir, { recursive: true });
  const caseAuthored = readAuthoredPlacements(caseId);
  const rows = cast.map((entry, index) => {
    const actor = minimalRuntimeActor(entry.actorId, entry.role, entry.runtimeAssetPath);
    const authored = caseAuthored[entry.actorId];
    const placement = generatedActorPlacement(actor, index, {
      scenarioId: caseId,
      ...(authored === undefined ? {} : { casePlacements: { [entry.actorId]: authored } }),
    });
    stationRunners.staging.run(
      {
        actorId: entry.actorId,
        supportSurface: authored?.supportSurface ?? "stretcher",
        plantOffsetMeters: authored?.plantOffsetMeters ?? { x: 0, y: 0, z: 0 },
      },
      { placement },
    );
    return {
      actorId: entry.actorId,
      role: entry.role,
      assetPath: entry.assetPath,
      placement: {
        ...placement,
        ...(authored === undefined ? {} : { plantOffsetMeters: authored.plantOffsetMeters, supportSurface: authored.supportSurface }),
      },
    };
  });
  const artifactPath = path.join(stageDir, "placements.json");
  await writeFile(artifactPath, `${JSON.stringify({
    schemaVersion: "openclinxr.dark-factory.station-staging-placement.v1",
    station: "staging_placement",
    implementation: IMPLEMENTATIONS.staging_placement,
    caseId,
    rows,
  }, null, 2)}\n`, "utf8");
  return {
    row: makeRow("staging_placement", "deterministic", [relStage(stageDir, "placements.json")], [
      `RAN in-process for the ${caseId} cast (${cast.length} actors): each resolves to a placement record with slotKind, world position, posture.`,
      "GAP note: the live actor-placement-ssot inspector (tools/openclinxr/evidence/actor-placement-ssot.ts) is a dev-server + browser verification surface; the deterministic scene-manifest data layer ran in-process here.",
    ]),
  };
}

/** Authored placement per actor, read from the case fixture. Absent when the case authors none. */
type AuthoredPlacementRow = { plantOffsetMeters: { x: number; y: number; z: number }; supportSurface: string };
type CaseAuthoredPlacement = { supportSurface?: string; plantOffsetMeters?: { x: number; y: number; z: number } } | null | undefined;
type CaseActorWithPlacement = { actors?: Array<{ actorId: string; placement?: CaseAuthoredPlacement }> } | undefined;
function readAuthoredPlacements(caseId: string): Record<string, AuthoredPlacementRow> {
  const scenario = findFixtureById(caseId) as CaseActorWithPlacement | undefined;
  const out: Record<string, AuthoredPlacementRow> = {};
  for (const actor of scenario?.actors ?? []) {
    const supportSurface = actor.placement?.supportSurface;
    const offset = actor.placement?.plantOffsetMeters;
    if (typeof supportSurface !== "string" || supportSurface.length === 0) continue;
    if (typeof offset !== "object" || offset === null) continue;
    if (typeof offset.x !== "number" || typeof offset.y !== "number" || typeof offset.z !== "number") continue;
    out[actor.actorId] = { plantOffsetMeters: { x: offset.x, y: offset.y, z: offset.z }, supportSurface };
  }
  return out;
}

/** Station 8: render (captureStationEnvironmentRooms, one shared dev server). */
async function runRenderStage(
  caseId: string,
  stageDir: string,
  options: { serverUrl?: string },
): Promise<StationRun> {
  const outputDir = path.join(stageDir, "capture");
  await mkdir(outputDir, { recursive: true });
  try {
    const manifest = await captureStationEnvironmentRooms({
      scenarioIds: [caseId],
      outputDir,
      ...(options.serverUrl !== undefined ? { baseUrl: options.serverUrl } : {}),
    });
    const entry = manifest.entries.find((e) => e.scenarioId === caseId);
    if (!entry) {
      throw new Error(`capture manifest for ${caseId} has no entry (entries=${manifest.entries.length})`);
    }
    const capturePath = path.join(outputDir, entry.imagePath);
    const classified = classifyRenderCapture({
      captureExists: await existsPath(capturePath),
      containment: entry.liveShell.actorContainment,
      meanFacingDeg: entry.liveShell.meanFacingDeg,
      nearOcclusionFraction: entry.liveShell.nearOcclusion?.fraction,
    });
    const capturePaths = [
      relStage(stageDir, `capture/${entry.imagePath}`),
      relStage(stageDir, "capture/capture-manifest.json"),
    ];
    const proofPaths = classified.classification === "deterministic" ? capturePaths : [];
    const row = makeRow("render", classified.classification, proofPaths, [
      `RAN live: loaded ${caseId} in scene-overview capture mode, waited for station shell + humanoid assets, screenshot written.`,
      `Live env=${entry.liveShell.environmentId ?? "?"}; capture-manifest source=live_scene.`,
      classified.note,
    ]);
    if (classified.classification !== "deterministic") row.diagnosticArtifactPaths = capturePaths;
    return { row };
  } catch (err) {
    return {
      row: makeRow("render", "error", [], [
        `Capture failed for ${caseId}: ${errMessage(err)}`,
      ]),
    };
  }
}

/** Build a minimal EncounterRuntimeActorAsset from a cast entry (placement only reads role). */
function minimalRuntimeActor(actorId: string, role: string, runtimeAssetPath: string): EncounterRuntimeActorAsset {
  return {
    actorId,
    embodiment: "humanoid",
    role: role as EncounterRuntimeActorAsset["role"],
    model: {
      assetId: actorId,
      version: "v1",
      kind: "humanoid_model",
      displayName: actorId,
      scenarioAssetId: actorId,
      blob: {
        storeKind: "app_public_fixture",
        containerName: "generated-humanoids",
        blobName: runtimeAssetPath,
        contentType: "model/gltf-binary",
        url: runtimeAssetPath,
      },
      reviewStatus: "fixture_approved_for_local_runtime",
      provenanceRefs: [],
      notEvidenceFor: ["production_asset_readiness", "quest_readiness", "clinical_validity", "scoring_validity"],
    },
    animationClips: [],
    gazeProfile: { defaultTarget: "learner_camera", supportsActorTargets: false },
  };
}

/* ------------------------------------------------------------------ */
/* Station 9: lip_sync (offline viseme timing, baked at build time)     */
/* ------------------------------------------------------------------ */

/**
 * One timed mouth cue, matching the rhubarb JSON export shape
 * (`mouthCues[]`: `{ start, end, value }`).
 */
export type LipSyncCue = { start: number; end: number; value: string };

export type RunLipSyncStationOptions = {
  utterance: string;
  /** Directory the synthesized audio + cue artifacts are written into. */
  outDir: string;
  /** Provided wav bytes path (e.g. Grok unary TTS output). The production path. */
  wavPath?: string;
  /** Explicit pre-made fixture wav path. Using it never shells `say`. */
  fixtureWavPath?: string;
};

export type LipSyncStationResult = {
  cues: LipSyncCue[];
  /** Tool that produced the cues (always "rhubarb" for this station). */
  tool: string;
  /** The explicitly-resolved binary path (rhubarb is NOT on PATH). */
  binary: string;
  /** Audio duration in seconds, from the rhubarb metadata. */
  audioDurationSeconds: number;
  /** Absolute path of the written mouth-cues artifact. */
  cueArtifactPath: string;
  /** Absolute path of the written manifest. */
  manifestArtifactPath: string;
};

/**
 * Resolve the rhubarb binary EXPLICITLY. It is NOT on PATH (measured 2026-08-23:
 * only reachable at ~/.openclinxr-tools/rhubarb/rhubarb), so a station that ran
 * `rhubarb` bare would fail on every machine that has not been hand-configured.
 * An env override is honoured for machines that keep the binary elsewhere; the
 * default is the measured location, not a PATH lookup.
 */
export function resolveRhubarbBinary(home: string = process.env["HOME"] ?? ""): string {
  return process.env["OPENCLINXR_RHUBARB_BIN"] ?? path.join(home, ".openclinxr-tools", "rhubarb", "rhubarb");
}

/**
 * The first authored spoken line a case declares, with the speaking actor
 * attached for voice mapping: the patient cold-open (`openingUtterance`,
 * ActorCardSchema), else the first touch-response `dialogueLine`.
 * The case definition drives what gets baked (Q1).
 */
export type LipSyncCaseSpeech = {
  utterance: string;
  actorId: string;
  role: string;
  genderPresentation?: string | undefined;
  displayName?: string | undefined;
};

export function firstAuthoredSpeech(scenario: Scenario | undefined): LipSyncCaseSpeech | undefined {
  if (!scenario) return undefined;
  for (const actor of scenario.actors) {
    const speech = {
      actorId: actor.actorId,
      role: actor.role,
      genderPresentation: actor.phenotype?.gender_presentation,
      displayName: actor.displayName,
    };
    if (actor.openingUtterance) return { ...speech, utterance: actor.openingUtterance };
    for (const touch of actor.bodyMechanics?.touchResponses ?? []) {
      if (touch.dialogueLine) return { ...speech, utterance: touch.dialogueLine };
    }
  }
  return undefined;
}

function firstAuthoredUtterance(scenario: Scenario | undefined): string | undefined {
  return firstAuthoredSpeech(scenario)?.utterance;
}

/**
 * Resolve the wav for the lip-sync bake. Production takes a provided wavPath
 * (e.g. Grok unary TTS bytes) and never shells system TTS. A recorded *.wav
 * already in outDir (the chain mkdir's stageDir before asking) resolves as
 * "provided". The fixture helper writeLipSyncFixtureWav runs only when
 * OPENCLINXR_LIP_SYNC_FIXTURE=1 or an explicit fixtureWavPath is given;
 * otherwise a missing wavPath throws.
 */
export function resolveLipSyncWavPath(options: RunLipSyncStationOptions): {
  kind: "provided" | "fixture-flag" | "fixture-path";
  wavPath: string;
} {
  if (options.wavPath !== undefined) return { kind: "provided", wavPath: options.wavPath };
  if (options.fixtureWavPath !== undefined) return { kind: "fixture-path", wavPath: options.fixtureWavPath };
  if (process.env["OPENCLINXR_LIP_SYNC_FIXTURE"] === "1") return { kind: "fixture-flag", wavPath: "" };
  try {
    const wavs = readdirSync(options.outDir)
      .filter((entry) => entry.toLowerCase().endsWith(".wav"))
      .sort();
    if (wavs.length === 1) {
      const onlyWav = wavs[0];
      if (onlyWav === undefined) throw new Error("resolveLipSyncWavPath: wavs.length === 1 but wavs[0] is missing");
      return { kind: "provided", wavPath: path.join(options.outDir, onlyWav) };
    }
  } catch {
    // missing outDir falls through to the throw below.
  }
  throw new Error(
    "lip_sync needs wavPath (Grok unary bytes); fixture TTS requires OPENCLINXR_LIP_SYNC_FIXTURE=1 or fixtureWavPath",
  );
}

/**
 * Resolve the wav for the lip-sync bake, writing a deterministic PCM sine
 * stand-in when the outDir is empty and OPENCLINXR_LIP_SYNC_DETERMINISTIC_PCM=1.
 * Shared by runLipSyncStation and runLipSyncStage so the S6 fallback is one
 * code path, not two copies. Without the flag an empty outDir still throws.
 */
export function resolveLipSyncWavPathAllowingDeterministicPcm(
  options: RunLipSyncStationOptions,
): { kind: "provided" | "fixture-flag" | "fixture-path"; wavPath: string } {
  try {
    return resolveLipSyncWavPath(options);
  } catch (resolveErr) {
    if (process.env["OPENCLINXR_LIP_SYNC_DETERMINISTIC_PCM"] !== "1") throw resolveErr;
    const wavPath = writeLipSyncFixtureWav(options.utterance, options.outDir, { mode: "deterministic-pcm" });
    return { kind: "provided", wavPath };
  }
}

/**
 * The offline lip-sync seam: Rhubarb `--exportFormat json` on provided wav
 * bytes. Production baker never shells system TTS; the fixture helper runs
 * only behind the fixture flag (see resolveLipSyncWavPath).
 *
 * Artifact names derive from a content hash of the utterance, so the same line
 * bakes the same files on every run (D9 determinism).
 */
export type LipSyncStationSpeech = {
  caseId?: string | undefined;
  actorId?: string | undefined;
  role?: string | undefined;
  genderPresentation?: string | undefined;
  displayName?: string | undefined;
  voiceId?: string | undefined;
};

export async function runLipSyncStation(
  options: RunLipSyncStationOptions & {
    speech?: LipSyncStationSpeech;
  },
): Promise<LipSyncStationResult> {
  let wavPath = "";
  try {
    const resolved = resolveLipSyncWavPathAllowingDeterministicPcm(options);
    wavPath =
      resolved.kind === "fixture-flag" ? await writeLipSyncFixtureWav(options.utterance, options.outDir) : resolved.wavPath;
  } catch {
    // No provided wav and no fixture flag: the package runLipSync falls back
    // to the build-time speech-synth step. Default speech context keeps the
    // station seam self-sufficient ({utterance, outDir} still bakes); the
    // synth error names the speech-synth step when synthesis itself fails.
    wavPath = "";
  }
  const raw = await stationRunners.lip_sync.run(
    { actorId: "lip_sync", visemeBank: "mpfb_phonemes" },
    {
      utterance: options.utterance,
      outDir: options.outDir,
      wavPath,
      speech: {
        caseId: options.speech?.caseId ?? "lip_sync",
        actorId: options.speech?.actorId ?? "lip_sync",
        role: options.speech?.role ?? "patient",
        genderPresentation: options.speech?.genderPresentation,
        displayName: options.speech?.displayName,
        voiceId: options.speech?.voiceId,
      },
    },
  );
  const cues = (raw["cues"] as LipSyncCue[] | undefined) ?? [];
  return {
    cues,
    tool: "rhubarb",
    binary: String(raw["binary"] ?? ""),
    audioDurationSeconds: Number(raw["audioDurationSeconds"] ?? 0),
    cueArtifactPath: String(raw["cueArtifactPath"] ?? ""),
    manifestArtifactPath: path.join(options.outDir, "lip-sync-manifest.json"),
  };
}

/**
 * Chain station 9: run the lip-sync bake for a case's first authored spoken
 * line. `absent` when the case authors no spoken line (matches how the
 * equipment station treats "declares none"); `error` when the offline pipeline
 * fails on a case that does speak.
 */
export async function runLipSyncStage(caseId: string, stageDir: string): Promise<StationRun> {
  const scenario = findFixtureById(caseId);
  const speech = firstAuthoredSpeech(scenario);
  if (!speech) {
    return {
      row: makeRow("lip_sync", "absent", [], [
        `Scenario ${caseId} authors no spoken line (no actor openingUtterance and no touch-response dialogueLine in the fixture); viseme timing is not applicable.`,
      ]),
    };
  }
  const { utterance } = speech;
  await mkdir(stageDir, { recursive: true });
  let wavPath = "";
  let wavNote = "kokoro build-time speech";
  try {
    const resolved = resolveLipSyncWavPathAllowingDeterministicPcm({ utterance, outDir: stageDir });
    if (resolved.kind === "fixture-flag") {
      wavPath = await writeLipSyncFixtureWav(utterance, stageDir);
    } else {
      wavPath = resolved.wavPath;
    }
    wavNote = resolved.kind;
  } catch {
    // No provided wav and no fixture flag: runLipSync below synthesises the
    // case line via the build-time speech-synth step and names that step if
    // synthesis fails.
    wavPath = "";
  }
  try {
    const result = (await stationRunners.lip_sync.run(
      { actorId: caseId, visemeBank: "mpfb_phonemes" },
      {
        utterance,
        outDir: stageDir,
        wavPath,
        speech: {
          caseId,
          actorId: speech.actorId,
          role: speech.role,
          genderPresentation: speech.genderPresentation,
          displayName: speech.displayName,
        },
      },
    )) as unknown as {
      cues: LipSyncCue[];
      cueArtifactPath: string;
      tool: string;
      binary: string;
      speech?: { voice?: string } | undefined;
    };
    const note = (result["speech"] as { voice?: string } | undefined)?.voice;
    if (note) wavNote = `kokoro ${note} build-time speech`;
    return {
      row: makeRow("lip_sync", "deterministic", [relStage(stageDir, path.basename(result.cueArtifactPath))], [
        `RAN offline: ${result.cues.length} cues, ${new Set(result.cues.map((c) => c.value)).size} distinct shapes via ${result.tool} (${result.binary}) on ${wavNote} for "${utterance}".`,
      ]),
    };
  } catch (err) {
    return {
      row: makeRow("lip_sync", "error", [], [
        `offline rhubarb pipeline failed for ${caseId}: ${errMessage(err)}`,
      ]),
    };
  }
}

/* ------------------------------------------------------------------ */
/* Station 10: world compile (compileEncounterMaterialization)          */
/* ------------------------------------------------------------------ */

/** Directory that ships dated encounter-materialization evidence JSONs. */
export const DEFAULT_PRIOR_EVIDENCE_DIR = path.join(REPO_ROOT, "docs", "openclinxr");

/**
 * Resolve the newest dated encounter-materialization evidence JSON for a case
 * (e.g. peds_asthma_parent_anxiety_v1 ->
 * encounter-materialization-evidence-peds-asthma-parent-anxiety-2026-05-28.json).
 * The dated file name drops the `_vN` suffix and hyphenates; the compile's own
 * datedSiblingPath keeps the raw scenarioId, so both spellings are accepted.
 * Returns null when no dated JSON validates for the case — compile requires a
 * prior report or a bundle report, so the station is not_run for those cases.
 */
export async function resolvePriorEvidencePathForScenario(
  scenarioId: string,
  priorEvidenceDir: string = DEFAULT_PRIOR_EVIDENCE_DIR,
): Promise<string | null> {
  const accepted = new Set([scenarioId, scenarioId.replace(/_(?:v\d+|\d+)$/, "")]);
  let entries: string[] = [];
  try {
    entries = await readdir(priorEvidenceDir);
  } catch {
    return null;
  }
  let best: { path: string; date: string } | null = null;
  for (const entry of entries) {
    const match = /^encounter-materialization-evidence-(.+)-(\d{4}-\d{2}-\d{2})\.json$/.exec(entry);
    if (!match) continue;
    const scenarioKey = match[1];
    if (scenarioKey === undefined) continue;
    if (!accepted.has(scenarioKey.replace(/-/g, "_"))) continue;
    const evidenceDate = match[2];
    if (evidenceDate === undefined) continue;
    if (!best || evidenceDate > best.date) {
      best = { path: path.join(priorEvidenceDir, entry), date: evidenceDate };
    }
  }
  if (!best) return null;
  // The file must actually be evidence.v1 for THIS case before a compile runs against it.
  try {
    const raw = JSON.parse(await readFile(best.path, "utf8")) as { schemaVersion?: unknown; scenarioId?: unknown };
    if (raw.schemaVersion !== "openclinxr.encounter-materialization-evidence.v1" || raw.scenarioId !== scenarioId) {
      return null;
    }
  } catch {
    return null;
  }
  return best.path;
}

/**
 * Map the compile graph's node ids to the chain's own baked artifacts for a case:
 * `actor:<actorId>:body` -> stage-body OBJ (generate_mesh.py build_source_body output),
 * `actor:<actorId>:wardrobe` -> stage-rig GLB (orchestrate_character.py output). Only
 * paths that exist on disk are returned; the WCG dirty rule treats a missing path as
 * unknown (= dirty), so nothing is fabricated here.
 */
export async function resolveChainArtifactPaths(
  caseId: string,
  caseDir: string,
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const bodyDir = path.join(caseDir, "stage-body");
  const rigDir = path.join(caseDir, "stage-rig");
  const presets = await dumpCasePresets(caseId, REPO_ROOT);
  for (const preset of Object.values(presets)) {
    const base = preset.output_name.replace(/\.glb$/u, "");
    const bodyObj = path.join(bodyDir, `${base}.obj`);
    if (await existsPath(bodyObj)) out[`actor:${preset.actor_id}:body`] = bodyObj;
    const glbPath = path.join(rigDir, preset.output_name);
    if (await existsPath(glbPath)) out[`actor:${preset.actor_id}:wardrobe`] = glbPath;
  }
  return out;
}

/**
 * Real baker runner for the world_compile station's planned bakes (issue #0).
 *
 * wardrobe_character nodes are re-baked through the chain's own headless-Blender
 * entrypoint (orchestrate_character.py --case-actor-preset <case>:<actor> — the
 * same command the rigging station uses), with the output written under the
 * world_compile station's own bake dir, NEVER clobbering stage-rig. No other
 * bakerId records wouldInvoke === "blender" in the current compile, so those
 * are skipped with a recorded reason.
 *
 * Fail-closed guards: a node whose spec lacks scenarioId/actorId, or whose
 * current artifact the chain did not produce, is skipped rather than baked
 * blind — without the `anny` package a full orchestrate silently emits ~0.8 MB
 * stub GLBs, so never invoke a baker whose inputs this chain did not produce.
 * Every outcome is recorded next to the bake; a failed bake is recorded and
 * re-thrown so the invocation report carries it too.
 */
export async function runChainWorldCompileBaker(
  input: plannedBakers.WorldCompileBakerRunnerInput & {
    bakeOutDir: string;
    invocationOutDir: string;
    equipmentGenerateRun?: (payload: Record<string, unknown>) => Record<string, unknown> | Promise<Record<string, unknown>>;
    signal?: AbortSignal;
  },
): Promise<void> {
  const { node, artifactPath } = input;
  await mkdir(input.invocationOutDir, { recursive: true });
  await mkdir(input.bakeOutDir, { recursive: true });
  const record: Record<string, unknown> = {
    schemaVersion: "openclinxr.world-compile.baker-invocation-node.v1",
    nodeId: node.nodeId,
    bakerId: node.bakerId,
    status: "invoked",
  };
  const recordPath = path.join(input.invocationOutDir, `${node.nodeId.replace(/[^A-Za-z0-9_.-]/g, "_")}.json`);
  try {
    if (node.wouldInvoke === "trellis") {
      const payload = equipmentGeneratePayloadFromSpec(node.spec);
      if (!payload) {
        record["status"] = "skipped";
        record["reason"] = "trellis node spec has no equipment_generate payload";
      } else {
        const planned = stationRunners.equipment_generate.plan(payload);
        if (planned.issues !== undefined) {
          throw new Error(planned.issues.map((issue) => issue.message).join("; "));
        }
        record["stationId"] = "equipment_generate";
        record["equipmentGeneratePlan"] = planned.plan;
        const live = input.equipmentGenerateRun ?? (process.env["OPENCLINXR_TRELLIS_LIVE"] === "1"
          ? (p: Record<string, unknown>) => stationRunners.equipment_generate.run(p)
          : undefined);
        if (live) {
          record["status"] = "invoked";
          record["equipmentGenerateRun"] = await live(payload);
        } else {
          record["status"] = "planned";
        }
      }
    } else if (node.bakerId !== "wardrobe_character") {
      record["status"] = "skipped";
      record["reason"] = `no chain bake entrypoint for bakerId ${node.bakerId}`;
    } else if (!node.spec.scenarioId || !node.spec.actorId) {
      record["status"] = "skipped";
      record["reason"] = "node spec lacks scenarioId/actorId; no preset to bake";
    } else if (!artifactPath) {
      record["status"] = "skipped";
      record["reason"] =
        "missing_artifact: the chain produced no wardrobe GLB for this node; refusing to bake blind (worktree stub trap)";
    } else {
      const presetId = `${node.spec.scenarioId}:${node.spec.actorId}`;
      const base = path.basename(artifactPath).replace(/\.glb$/i, "");
      const glbOut = path.join(input.bakeOutDir, `${base}.glb`);
      await runBlenderExec(`dark-factory world-compile bake ${presetId}`, [ORCHESTRATE, "--case-actor-preset", presetId, "--output-glb", glbOut], REPO_ROOT, input.signal);
      // orchestrate_character.py exits 0 even when the Blender stage fails to
      // write the GLB (measured in the rigging station); the file is the evidence.
      if (!(await existsPath(glbOut))) {
        throw new Error(`orchestrate_character.py exited 0 but produced no GLB at ${glbOut}`);
      }
      record["status"] = "invoked";
      record["presetId"] = presetId;
      record["outputGlb"] = relStage(input.bakeOutDir, `${base}.glb`);
    }
  } catch (err) {
    record["status"] = "failed";
    record["error"] = errMessage(err);
  }
  await writeFile(recordPath, `${JSON.stringify(record, null, 2)}\n`, "utf8");
  if (record["status"] === "failed") {
    throw new Error(`${node.nodeId}: ${String(record["error"])}`);
  }
}

/**
 * Station 10: run the WCG compile for a case, then execute the plan. The
 * worldview editor drives a compile by running the dark-factory chain:
 * compileEncounterMaterialization reads the newest dated evidence JSON for the
 * case (docs/openclinxr), hashes the chain's own stage-body/stage-rig
 * artifacts as the current-artifact view, and writes the compiled evidence JSON
 * (compileNodes + wouldInvoke/skippedBakers) under stage-world-compile/.
 * The planned-baker invoker then runs a baker runner for every node the plan
 * marked wouldInvoke === "blender" (locked wardrobes stay skipped); the chain's
 * real runner re-bakes the wardrobe through orchestrate_character.py into
 * stage-world-compile/bakes/ — never clobbering stage-rig.
 */
async function runWorldCompileStage(
  caseId: string,
  stageDir: string,
  caseDir: string,
  signal?: AbortSignal,
): Promise<StationRun> {
  const priorPath = await resolvePriorEvidencePathForScenario(caseId);
  if (!priorPath) {
    return {
      row: makeRow("world_compile", "not_run", [], [
        `No dated encounter-materialization-evidence JSON for ${caseId} under docs/openclinxr/; compileEncounterMaterialization requires a prior report or a bundle report. Only the #286-covered case (${COVERED_BY_286.join(", ")}) ships one.`,
      ]),
    };
  }
  await mkdir(stageDir, { recursive: true });
  const artifactPathsByNodeId = await resolveChainArtifactPaths(caseId, caseDir);
  const outPath = path.join(stageDir, "compiled-evidence.json");
  try {
    const caseDocument = findFixtureById(caseId);
    const result = await compileEncounterMaterialization({
      priorPath,
      outPath,
      ...(caseDocument ? { caseContentIdentity: authoredScenarioContentIdentity(caseDocument) } : {}),
      artifactPathsByNodeId,
    });
    const plannerNodes = (result.report.compileNodes ?? []) as CompilePlanNode[];
    // Execute the plan: hand every wouldInvoke === "blender" node to the
    // chain's real baker runner; locked/cached wardrobes stay skipped.
    const bakeOutDir = path.join(stageDir, "bakes");
    const invocationOutDir = path.join(stageDir, "baker-invocations");
    const invocationReport = await plannedBakers.invokePlannedWorldCompileBakers(
      plannerNodes,
      (input) =>
        runChainWorldCompileBaker({
          ...input,
          bakeOutDir,
          invocationOutDir,
          ...(signal !== undefined ? { signal } : {}),
        }),
      {
        artifactPathsByNodeId,
        runnerName:
          "multi-case-runner.ts runChainWorldCompileBaker (wardrobe_character -> orchestrate_character.py --case-actor-preset <case>:<actor>; bake output under stage-world-compile/bakes, never clobbering stage-rig)",
      },
    );
    const invocationReportPath = path.join(stageDir, "planned-baker-invocations.json");
    await writeFile(invocationReportPath, `${JSON.stringify(invocationReport, null, 2)}\n`, "utf8");
    const assetGenerationQueueReport = buildEncounterAssetGenerationQueueReport({
      request: buildEncounterAssetGenerationRequestForScenario(caseId),
      compileResult: result,
    });
    await writeFile(
      path.join(stageDir, "asset-generation-queue.json"),
      `${JSON.stringify(assetGenerationQueueReport, null, 2)}\n`,
      "utf8",
    );
    const invocationArtifacts: string[] = [relStage(stageDir, "planned-baker-invocations.json")];
    for (const dir of [invocationOutDir, bakeOutDir]) {
      try {
        for (const entry of await readdir(dir)) invocationArtifacts.push(relStage(dir, entry));
      } catch {
        // No per-node records / no bake outputs for this compile; fine.
      }
    }
    const stationArtifactPath = path.join(stageDir, "world-compile-station.json");
    await writeFile(
      stationArtifactPath,
      `${JSON.stringify({
        schemaVersion: "openclinxr.dark-factory.station-world-compile.v1",
        station: "world_compile",
        implementation: IMPLEMENTATIONS.world_compile,
        caseId,
        priorPath: relStage(path.dirname(priorPath), path.basename(priorPath)),
        compileVersion: result.compileVersion,
        skippedBakers: result.skippedBakers,
        nodeCount: plannerNodes.length,
        wouldInvokeBlenderCount: plannerNodes.filter((n) => n.wouldInvoke === "blender").length,
        wouldInvokeTrellisCount: plannerNodes.filter((n) => n.wouldInvoke === "trellis").length,
        plannedBakerInvocations: {
          plannedCount: invocationReport.plannedCount,
          invokedCount: invocationReport.invokedCount,
          skippedCount: invocationReport.skippedCount,
          failedCount: invocationReport.failedCount,
        },
        artifactPathsByNodeId,
      }, null, 2)}\n`,
      "utf8",
    );
    return {
      row: makeRow("world_compile", "deterministic", [
        relStage(stageDir, "compiled-evidence.json"),
        relStage(stageDir, "world-compile-station.json"),
        relStage(stageDir, "asset-generation-queue.json"),
        ...invocationArtifacts,
      ], [
        `RAN compileEncounterMaterialization for ${caseId} (prior ${path.basename(priorPath)}): compileVersion ${result.compileVersion}, ${plannerNodes.length} compile node(s), ${result.skippedBakers.length} wardrobe baker(s) skipped, ${plannerNodes.filter((n) => n.wouldInvoke === "blender").length} node(s) plan blender. invokePlannedWorldCompileBakers executed the plan: ${invocationReport.invokedCount} planned bake(s) invoked, ${invocationReport.skippedCount} skipped (lock/cache/stale), ${invocationReport.failedCount} failed — see planned-baker-invocations.json.`,
      ]),
    };
  } catch (err) {
    return {
      row: makeRow("world_compile", "error", [], [
        `compileEncounterMaterialization failed for ${caseId}: ${errMessage(err)}`,
      ]),
    };
  }
}

/* ------------------------------------------------------------------ */
/* Chain assembly                                                      */
/* ------------------------------------------------------------------ */

export function relStage(stageDir: string, fileName: string): string {
  // Store repo-root-relative evidence paths so they resolve on any checkout.
  return path.relative(REPO_ROOT, path.join(stageDir, fileName));
}

function errMessage(err: unknown): string {
  if (err instanceof Error) return err.message.split("\n").slice(0, 3).join(" ");
  return String(err);
}

function executionCommandsFor(): Record<string, string> {
  return {
    case_to_actor_params: "in-process orchestrate_character.py resolve_case_actor_params_with_source (case-definition phenotype export when authored, else legacy preset row)",
    body: "python3 tools/openclinxr/asset-pipeline/anny/generate_mesh.py --params <preset params> --output <obj> --manifest <json>",
    clothing: "in-process tools/openclinxr/asset-pipeline/makeclothes/garment-selection-by-role.ts resolveAnnyGarmentLayers / resolveHm08UpperGarment",
    rigging: "python3 tools/openclinxr/asset-pipeline/anny/orchestrate_character.py --case-actor-preset <id> --output-glb <glb>",
    room: "in-process @openclinxr/room-building/room-chain runRoomChain(<registered environmentId>), else explicit parametric buildStationEnvironment fallback",
    equipment: "in-process apps/ui-xr/src/station-equipment-builders.ts buildDeclaredEquipmentGeometry(<equipmentId>)",
    staging_placement: "in-process packages/openclinxr/asset-registry/src/actor-placement.ts generatedActorPlacement(cast, index)",
    render: "in-process tools/openclinxr/evidence/ui-xr-environment-room-capture.ts captureStationEnvironmentRooms (one shared dev server per batch)",
    lip_sync: "in-process multi-case-runner.ts runLipSyncStation (provided wavPath -> rhubarb --exportFormat json; fixture helper only behind OPENCLINXR_LIP_SYNC_FIXTURE=1; else Kokoro build-time speech-synth with case-actor voice; binary resolved explicitly from ~/.openclinxr-tools/rhubarb/rhubarb, NOT on PATH)",
    world_compile: "in-process tools/openclinxr/factory/encounter-materialization-compile.ts compileEncounterMaterialization (newest dated evidence JSON + chain stage-body/stage-rig artifact hashes -> compiled-evidence.json), then tools/openclinxr/factory/invoke-planned-world-compile-bakers.ts invokePlannedWorldCompileBakers with the chain's real baker runner (wardrobe_character -> python3 orchestrate_character.py --case-actor-preset <case>:<actor> --output-glb <stage-world-compile>/bakes/<name>.glb; locked wardrobes stay skipped)",
  };
}

/**
 * Run the nine-station dark-factory chain for one scenario id.
 * Writes per-stage artifacts under `<evidenceDir>/<caseId>/stage-<name>/` and returns
 * the station table (#286 shape).
 */
export async function runCaseChain(
  scenarioId: string,
  options: RunCaseChainOptions = {},
): Promise<PipelineStationTable> {
  const evidenceDir = options.evidenceDir ?? DEFAULT_EVIDENCE_DIR;
  const caseDir = path.join(evidenceDir, "cases", scenarioId);
  const cwd = REPO_ROOT;
  const signal = options.signal; signal?.throwIfAborted();
  const stations: StationRow[] = [];
  stations.push((await runCaseToActorParams(scenarioId, path.join(caseDir, "stage-case-params"), cwd)).row); signal?.throwIfAborted();
  stations.push((await runBodyStage(scenarioId, path.join(caseDir, "stage-body"), cwd, signal)).row); signal?.throwIfAborted();
  stations.push((await runClothingStage(scenarioId, path.join(caseDir, "stage-clothing"))).row); signal?.throwIfAborted();
  stations.push((await runRiggingStage(scenarioId, path.join(caseDir, "stage-rig"), cwd, signal)).row); signal?.throwIfAborted();
  stations.push((await runRoomStage(scenarioId, path.join(caseDir, "stage-room"))).row); signal?.throwIfAborted();
  stations.push((await runEquipmentStage(scenarioId, path.join(caseDir, "stage-equipment"))).row); signal?.throwIfAborted();
  stations.push((await runPlacementStage(scenarioId, path.join(caseDir, "stage-placement"))).row); signal?.throwIfAborted();
  stations.push((await runRenderStage(scenarioId, path.join(caseDir, "stage-render"), { ...(options.renderServerUrl !== undefined ? { serverUrl: options.renderServerUrl } : {}) })).row); signal?.throwIfAborted();
  stations.push((await runLipSyncStage(scenarioId, path.join(caseDir, "stage-lip-sync"))).row); signal?.throwIfAborted();
  stations.push((await runWorldCompileStage(scenarioId, path.join(caseDir, "stage-world-compile"), caseDir, signal)).row); signal?.throwIfAborted();

  const table: PipelineStationTable = {
    schemaVersion: "openclinxr.dark-factory-station-table.v1",
    caseId: scenarioId,
    chain: [...DARK_FACTORY_CHAIN_STATIONS],
    generatedAt: new Date().toISOString(),
    runner: "tools/openclinxr/dark-factory/multi-case-runner.ts (issue-288)",
    executionCommands: executionCommandsFor(),
    stations,
  };
  await mkdir(caseDir, { recursive: true });
  await writeFile(
    path.join(caseDir, "pipeline-station-table.json"),
    `${JSON.stringify(table, null, 2)}\n`,
    "utf8",
  );
  return table;
}

/** Write the pre-fix artifact (population + #286 coverage) BEFORE any station runs. */
export async function writePreFixArtifact(options: {
  evidenceDir?: string;
  population?: string[];
}): Promise<PreFixArtifact> {
  const evidenceDir = options.evidenceDir ?? DEFAULT_EVIDENCE_DIR;
  const population = options.population ?? (await enumerateCasePopulation());
  // Snapshot the rollup this run replaces so the old figures stay readable after the re-run —
  // the drift between the two measurements is the point of recording it at all.
  let supersededRollup: SupersededRollupSnapshot | undefined;
  try {
    const prior = JSON.parse(
      await readFile(path.join(evidenceDir, "multi-case-rollup.json"), "utf8"),
    ) as MultiCaseRollup;
    supersededRollup = {
      generatedAt: prior.generatedAt,
      casesFullyDeterministic: prior.summary.casesFullyDeterministic,
      deterministicStationTotals: prior.summary.deterministicStationTotals,
      frontierCounts: prior.summary.frontierCounts,
    };
  } catch {
    supersededRollup = undefined;
  }
  const artifact: PreFixArtifact = {
    schemaVersion: "openclinxr.dark-factory-multi-case.pre-fix.v1",
    generatedAt: new Date().toISOString(),
    population,
    populationSource: "apps/ui-xr/public/xr-assets/generated/*/learner-runtime-bundle.v1.json (shipped station bundles)",
    coveredBy286: [...COVERED_BY_286],
    ...(supersededRollup !== undefined ? { supersededRollup } : {}),
    notes: [
      "#286 ran exactly one case (peds_asthma_parent_anxiety_v1) and ended in a live render; its per-stage runner scripts were never landed (git ls-files shows JSON/OBJ/PNG outputs and no .ts under .openclinxr/evidence/issue-286/).",
      "This run chains the same adopted stations (#286-recorded implementations) over the whole shipped case population; no numeric target is asserted here — the roll-up reports what happened per case per station.",
      "case_to_actor_params/body/rigging sustain only cases with a CASE_ACTOR_PRESETS entry; room/equipment/placement/render are expected to sustain the full population.",
    ],
  };
  if (supersededRollup) {
    artifact.notes.push(
      `Supersedes the ${supersededRollup.generatedAt} rollup (casesFullyDeterministic ${supersededRollup.casesFullyDeterministic}/${population.length}, frontierCounts ${JSON.stringify(supersededRollup.frontierCounts)}); its headline figures are recorded above so the drift between the two measurements stays readable.`,
    );
  }
  await mkdir(evidenceDir, { recursive: true });
  await writeFile(path.join(evidenceDir, "pre-fix.json"), `${JSON.stringify(artifact, null, 2)}\n`, "utf8");
  return artifact;
}

/**
 * A case is fully deterministic when no station is `error` or `not_run`.
 * `absent` means NOT APPLICABLE — the scenario declares nothing for that
 * station — and is a successful outcome, so it does not disqualify (issue #607:
 * ten of fourteen bank cases declare no equipment; barring them on `absent`
 * capped the headline forever). Extracted from the inline roll-up predicate so
 * the rule is a pure, testable function of the station classifications alone.
 */
export function isCaseFullyDeterministic(
  stations: readonly { classification: StationClassification }[],
): boolean {
  return !stations.some(
    (s) => s.classification === "error" || s.classification === "not_run",
  );
}

/**
 * Run the chain over the whole population and emit one station table per case
 * plus a roll-up. The render station shares ONE dev server for the whole batch.
 */
export async function runMultiCaseChain(options: RunMultiCaseChainOptions = {}): Promise<MultiCaseRollup> {
  const evidenceDir = options.evidenceDir ?? DEFAULT_EVIDENCE_DIR;
  const population = options.population ?? (await enumerateCasePopulation());
  const signal = options.signal; signal?.throwIfAborted();
  // The digests of the tree THIS run measures, taken before any station runs: the rollup's
  // numbers are only about this tree, and the hashes are how a later reader can tell.
  const measuredInputs = currentInputDigests();
  await writePreFixArtifact({ evidenceDir, population });

  let server: PortlessDevServer | undefined;
  try {
    server = await spawnPortlessDevServer({
      filter: "@openclinxr/ui-xr",
      readyTimeoutMs: 180_000,
    });
    signal?.throwIfAborted(); // abort during boot: finally stops the server, batch never runs
    const tables: PipelineStationTable[] = [];
    for (const caseId of population) { signal?.throwIfAborted();
      const table = await runCaseChain(caseId, { evidenceDir, renderServerUrl: server.url, ...(signal !== undefined ? { signal } : {}) });
      tables.push(table);
    }

    const deterministicStationTotals: Partial<Record<DarkFactoryStationId, number>> = {};
    const frontierCounts: Partial<Record<DarkFactoryStationId, number>> = {};
    const frontiers: CaseFrontier[] = [];
    for (const table of tables) {
      for (const station of table.stations) {
        if (station.classification === "deterministic") {
          deterministicStationTotals[station.stationId] = (deterministicStationTotals[station.stationId] ?? 0) + 1;
        }
      }
      const firstBlocked = table.stations.find(
        (s) => s.classification === "error" || s.classification === "not_run",
      );
      const frontier: CaseFrontier = {
        caseId: table.caseId,
        fullyDeterministic: isCaseFullyDeterministic(table.stations),
        deterministicStationCount: table.stations.filter((s) => s.classification === "deterministic").length,
        firstNonDeterministicStation: firstBlocked?.stationId ?? null,
        stoppedAtReason: firstBlocked
          ? `station ${firstBlocked.stationId}: ${firstBlocked.notes[0] ?? firstBlocked.classification}`
          : "",
      };
      frontiers.push(frontier);
      if (firstBlocked) {
        frontierCounts[firstBlocked.stationId] = (frontierCounts[firstBlocked.stationId] ?? 0) + 1;
      }
    }

    const rollup: MultiCaseRollup = {
      schemaVersion: "openclinxr.dark-factory-multi-case-rollup.v1",
      generatedAt: new Date().toISOString(),
      runner: "tools/openclinxr/dark-factory/multi-case-runner.ts (issue-288)",
      measuredInputs,
      stale: false,
      population: population.map((caseId) => ({
        caseId,
        coveredBy286: COVERED_BY_286.includes(caseId as (typeof COVERED_BY_286)[number]),
      })),
      summary: {
        casesAttempted: tables.length,
        casesFullyDeterministic: frontiers.filter((f) => f.fullyDeterministic).length,
        deterministicStationTotals,
        frontierCounts,
        coverageNotes: [
          "The roll-up reports what happened per case per station; no pass rate is asserted.",
          "case_to_actor_params/body/rigging are bounded by the resolver union (resolve_case_actor_params_with_source: authored phenotype-export entries + legacy preset rows); room/equipment/placement/render are bounded by the scenario fixtures and run over the full population.",
          "measuredInputs records the sha256 of every input that decides station resolution (multi-case-runner.ts, orchestrate_character.py); a reader can compare against the tree, and the artifact declares stale: true when one has moved. supersededRollup figures for the measurement this run replaced are in pre-fix.json.",
        ],
      },
      cases: tables,
    };
    await mkdir(evidenceDir, { recursive: true });
    await writeFile(path.join(evidenceDir, "multi-case-rollup.json"), `${JSON.stringify(rollup, null, 2)}\n`, "utf8");
    // Explicit second copy only: no canonical publication by default.
    if (options.publishRollupPath) {
      const ownedDir = path.dirname(options.publishRollupPath);
      await mkdir(ownedDir, { recursive: true });
      await writeFile(options.publishRollupPath, `${JSON.stringify(rollup, null, 2)}\n`, "utf8");
    }
    return rollup;
  } finally {
    if (server) {
      try {
        await stopPortlessDevServer(server.proc);
      } catch {
        // ignore
      }
    }
  }
}

/* ------------------------------------------------------------------ */
/* Standalone CLI                                                      */
/* ------------------------------------------------------------------ */

/**
 * Refuse a rollup whose deciding inputs have moved since it was generated: when a recorded
 * digest no longer matches the tree, rewrite the artifact in place with `stale: true`,
 * preserving the data and the recorded digests (the drift between them is the point). The
 * full re-run is the expensive half; this is the cheap half — it makes an outdated artifact
 * say so without regenerating it, so a reader is never pointed at numbers the tree no
 * longer produced. Returns true when the artifact was marked stale.
 */
export async function refreshRollupStaleness(options: { evidenceDir?: string } = {}): Promise<boolean> {
  const evidenceDir = options.evidenceDir ?? DEFAULT_EVIDENCE_DIR;
  const rollupPath = path.join(evidenceDir, "multi-case-rollup.json");
  let rollup: MultiCaseRollup;
  try {
    rollup = JSON.parse(await readFile(rollupPath, "utf8")) as MultiCaseRollup;
  } catch {
    return false; // no artifact to refuse
  }
  const declared: Record<string, string> = rollup.measuredInputs ?? {};
  const drifted = ROLLUP_DECIDING_INPUTS.filter((rel) => declared[rel] !== sha256OfInput(rel));
  const recipeDrifted = learnerBodyRecipeDisagrees();
  if (drifted.length === 0 && !recipeDrifted) return false;
  if (rollup.stale === true) return true; // already refused
  rollup.stale = true;
  await writeFile(rollupPath, `${JSON.stringify(rollup, null, 2)}\n`, "utf8");
  return true;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const caseIndex = args.indexOf("--case");
  const dirIndex = args.indexOf("--evidence-dir");
  const evidenceDir = (dirIndex >= 0 && args[dirIndex + 1]) || process.env["OPENCLINXR_EVIDENCE_DIR"] || undefined;
  const all = args.includes("--all");
  const publishCanonical = args.includes("--publish-canonical");
  const wantsRefresh = args.includes("--refresh-stale");
  if (publishCanonical && !all) {
    console.error("usage: multi-case-runner.ts --case <scenarioId> [--evidence-dir <dir>] | --all [--evidence-dir <dir>] [--publish-canonical] | --refresh-stale");
    console.error("REFUSED: --publish-canonical requires --all");
    process.exit(1);
  }
  if (publishCanonical && (caseIndex >= 0 || wantsRefresh)) {
    console.error("usage: multi-case-runner.ts --case <scenarioId> [--evidence-dir <dir>] | --all [--evidence-dir <dir>] [--publish-canonical] | --refresh-stale");
    console.error("REFUSED: --publish-canonical is incompatible with --case or --refresh-stale");
    process.exit(1);
  }
  if (wantsRefresh) {
    const marked = await refreshRollupStaleness();
    console.log(marked ? "ROLLUP_MARKED_STALE" : "ROLLUP_CURRENT");
    return;
  }
  const caseArg = args[caseIndex + 1];
  if (caseIndex >= 0 && caseArg) {
    const table = await runCaseChain(caseArg, { ...(evidenceDir !== undefined ? { evidenceDir } : {}) });
    console.log(`CASE_DONE ${table.caseId} stations=${table.stations.length}`);
    console.log(JSON.stringify(table.stations.map((s) => ({ id: s.stationId, classification: s.classification, artifacts: s.artifactPaths.length })), null, 2));
    return;
  }
  if (all) {
    const publishRollupPath = publishCanonical
      ? path.join(REPO_ROOT, ".openclinxr", "evidence", "factory-run", "multi-case-rollup.json")
      : undefined;
    const rollup = await runMultiCaseChain({
      ...(evidenceDir !== undefined ? { evidenceDir } : {}),
      ...(publishRollupPath !== undefined ? { publishRollupPath } : {}),
    });
    console.log(`MULTI_CASE_DONE cases=${rollup.summary.casesAttempted} fullyDeterministic=${rollup.summary.casesFullyDeterministic}`);
    console.log(JSON.stringify({ frontierCounts: rollup.summary.frontierCounts, deterministicTotals: rollup.summary.deterministicStationTotals }, null, 2));
    return;
  }
  console.error("usage: multi-case-runner.ts --case <scenarioId> [--evidence-dir <dir>] | --all [--evidence-dir <dir>] [--publish-canonical] | --refresh-stale");
  process.exit(1);
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  void main().catch((err) => {
    console.error("RUNNER_FAIL", err);
    process.exit(1);
  });
}
