import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { withComputeSlotSync } from "@openclinxr/compute-slots/slots";
import { factoryStationSchemas } from "@openclinxr/factory-station-core/catalog";
import type { StationPlan, StationRunner } from "@openclinxr/factory-station-core/runner";
import {
  findEquipmentSubject,
  repoRoot,
  resolveExistingViewPaths,
} from "./subjects.js";
import { R5_BEST_DECIMATION_TARGET, r5BestBakeArgvExtra, r5BestInputImages, r5BestPlanFields } from "./r5_best.js";
import { equipmentFreezeRecordPath, readEquipmentRuntimeFreeze } from "@factory-stations-lib/equipment-freeze";
import { equipmentFreezeIsPublishVerified, publishAndFreezeEquipmentBake } from "@factory-stations-lib/equipment-publish";
export type EquipmentGeneratePlan = StationPlan & {
  subjectId: string;
  packId: string;
  requestedViewCount: number;
  viewCount: number;
  inputImagePaths: string[];
  inputImagePath: string | null;
  remesh: boolean;
  seed: number;
  decimationTarget: number;
  outputDir: string;
  processIsolation: "fresh_subprocess";
  conditioning: "single-view" | "multi-view" | "no-images";
  /** Bake export file name inside outputDir (`<subjectId>.glb`, deterministic at plan time). */
  glbExportName: string;
  /** Per-subject freeze JSON path under the freeze root. */
  freezeRecordPath: string;
  exportTreatment: "r5-best" | null;
  treatmentPipeline: readonly string[] | null;
  /** Runtime asset URL for the declared subject, or null when unfrozen or not publish-backed. */
  runtimeAssetUrl: string | null;
};

function trellisOutRoot(root: string): string {
  return process.env["OPENCLINXR_TRELLIS_OUT"] ?? path.join(root, ".openclinxr/evidence/trellis-bake");
}

export function planEquipmentGenerate(
  input: unknown,
): import("@openclinxr/factory-station-core/runner").StandardFailureResult | { readonly value: Record<string, unknown>; readonly plan: EquipmentGeneratePlan; readonly issues?: undefined } {
  const checked = factoryStationSchemas.equipment_generate["~standard"].validate(input);
  if (checked.issues !== undefined) return checked;

  const subjectId = String(checked.value["subjectId"]);
  const packId = String(checked.value["packId"]);
  const entry = findEquipmentSubject(subjectId) ?? findEquipmentSubject(packId);
  if (!entry) {
    return { issues: [{ message: `unknown subjectId ${subjectId}`, path: ["subjectId"] }] };
  }

  const root = repoRoot();
  const r5Best = r5BestPlanFields(checked.value);
  const packImagePaths = resolveExistingViewPaths(entry, root);
  const inputImagePaths = r5Best.exportTreatment ? r5BestInputImages(entry.subjectId, packImagePaths, root) : packImagePaths;
  const viewCount = inputImagePaths.length;
  const requestedViewCount = Number(checked.value["viewCount"]);
  const remesh = Boolean(checked.value["remesh"]);
  const seed = Number(checked.value["seed"]);
  const decimationTarget = Number(checked.value["decimationTarget"]);

  const freeze = readEquipmentRuntimeFreeze(entry.subjectId);
  const freezeUrlIsBacked = freeze !== null && equipmentFreezeIsPublishVerified(freeze);

  const plan: EquipmentGeneratePlan = {
    mode: "dry-run",
    stationId: "equipment_generate",
    subjectId: entry.subjectId,
    packId,
    requestedViewCount,
    viewCount,
    inputImagePaths,
    inputImagePath: inputImagePaths[0] ?? null,
    remesh,
    seed,
    decimationTarget,
    outputDir: path.join(trellisOutRoot(root), entry.subjectId),
    processIsolation: "fresh_subprocess",
    conditioning: viewCount === 0 ? "no-images" : viewCount === 1 ? "single-view" : "multi-view",
    glbExportName: `${entry.subjectId}.glb`,
    freezeRecordPath: equipmentFreezeRecordPath(entry.subjectId),
    exportTreatment: r5Best.exportTreatment,
    treatmentPipeline: r5Best.treatmentPipeline,
    runtimeAssetUrl: freezeUrlIsBacked ? (freeze?.runtimeAssetUrl ?? null) : null,
  };
  return { value: checked.value, plan };
}

export type EquipmentGenerateRunOptions = {
  extraArgv?: string[];
  hfDemo?: boolean;
  noRemesh?: boolean;
  textureSize?: number | null;
};

/**
 * Spawns run_bake_isolated.py in a fresh subprocess. Tests must call plan(), not run().
 */
export function runEquipmentGenerate(input: unknown, options: EquipmentGenerateRunOptions = {}): Record<string, unknown> {
  const planned = planEquipmentGenerate(input);
  if (planned.issues !== undefined) {
    throw new Error(planned.issues.map((issue) => issue.message).join("; "));
  }
  const plan: EquipmentGeneratePlan = planned.plan;
  if (plan.viewCount === 0) {
    throw new Error(`No input images found for subject ${plan.subjectId}`);
  }

  const root = repoRoot();
  const home = process.env["HOME"] ?? "/Users/patrick";
  const venvPython = path.resolve(home, ".openclinxr-tools/trellis2-apple/venv/bin/python3");
  const trellisRoot = path.resolve(home, ".openclinxr-tools/trellis2-apple/src");
  const weightsPath = path.resolve(home, "ComfyUI/models/trellis2");
  const dinov3Path = path.resolve(home, "ComfyUI/models/dinov3");
  const bakeScript = path.join(root, "tools/openclinxr/evidence/blender/run_bake_isolated.py");
  mkdirSync(plan.outputDir, { recursive: true });

  const argv: string[] = [
    bakeScript,
    "--subject-id",
    plan.subjectId,
    "--display-name",
    findEquipmentSubject(plan.subjectId)?.displayName ?? plan.subjectId,
    "--output-dir",
    plan.outputDir,
    "--weights-path",
    weightsPath,
    "--dinov3-path",
    dinov3Path,
    "--trellis-root",
    trellisRoot,
    "--seed",
    String(plan.seed),
  ];
  if (plan.remesh) argv.push("--remesh");
  if (options.noRemesh) argv.push("--no-remesh");
  if (options.hfDemo) argv.push("--hf-demo");
  const r5BestRun = plan.exportTreatment === "r5-best";
  if (options.textureSize != null && !r5BestRun) argv.push("--texture-size", String(options.textureSize));
  if (!r5BestRun) argv.push("--decimation-target", String(plan.decimationTarget));
  if (options.extraArgv) argv.push(...options.extraArgv);
  for (const img of plan.inputImagePaths) argv.push("--input-image", img);
  if (r5BestRun) argv.push(...r5BestBakeArgvExtra());

  withComputeSlotSync("gpu", { label: `equipment-generate:${plan.subjectId}`, cwd: root }, () =>
    execFileSync(venvPython, argv, {
      encoding: "utf8",
      cwd: root,
      timeout: 3_600_000,
      env: { ...process.env, PYTHONUNBUFFERED: "1", PYTORCH_ENABLE_MPS_FALLBACK: "1" },
      maxBuffer: 10 * 1024 * 1024,
    }));

  const reportPath = path.join(plan.outputDir, "bake-measure.json");
  if (existsSync(reportPath)) {
    const report = JSON.parse(readFileSync(reportPath, "utf8")) as Record<string, unknown>;
    const freezeRecordPath = equipmentFreezeRecordPath(plan.subjectId);
    if (report["verdict"] === "mesh_exported") {
      // Publish-then-freeze: the hash-verified GLB is published before the freeze JSON records its URL.
      const publication = publishAndFreezeEquipmentBake({
        subjectId: plan.subjectId,
        displayName: findEquipmentSubject(plan.subjectId)?.displayName ?? plan.subjectId,
        seed: plan.seed,
        remesh: plan.remesh,
        decimationTarget: r5BestRun ? R5_BEST_DECIMATION_TARGET : plan.decimationTarget,
        bakeOutputDir: plan.outputDir,
        glbExportName: plan.glbExportName,
      });
      if (publication.ok) {
        return {
          ...report,
          subjectId: plan.subjectId,
          runtimeAssetUrl: publication.runtimeAssetUrl,
          freezeRecordPath,
          glbSha256: publication.freezeRecord.glbSha256,
          publishStatus: "published",
        };
      }
      return {
        ...report,
        subjectId: plan.subjectId,
        runtimeAssetUrl: null,
        freezeRecordPath,
        publishStatus: "failed",
        publishFailureReason: publication.reason,
        ...(publication.detail ? { publishFailureDetail: publication.detail } : {}),
      };
    }
    return { ...report, subjectId: plan.subjectId, runtimeAssetUrl: null, freezeRecordPath };
  }
  return {
    subjectId: plan.subjectId,
    status: "spawned_without_report",
    runtimeAssetUrl: null,
    freezeRecordPath: equipmentFreezeRecordPath(plan.subjectId),
  };
}

export const equipmentGenerateRunner: StationRunner = {
  stationId: "equipment_generate",
  validate: (value) => factoryStationSchemas.equipment_generate["~standard"].validate(value),
  plan: (value) => planEquipmentGenerate(value),
  run: (value, options) => runEquipmentGenerate(value, options as EquipmentGenerateRunOptions | undefined),
};
