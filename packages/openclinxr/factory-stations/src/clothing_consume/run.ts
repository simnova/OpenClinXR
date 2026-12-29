import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { factoryStationSchemas } from "@openclinxr/factory-station-core/catalog";
import { repoRoot } from "@openclinxr/factory-station-core/runner";
import { planFromCatalog, type StationPlanResult, type StationRunner } from "@openclinxr/factory-station-core/runner";
import { spawnBlenderProcess } from "@openclinxr/factory-station-core/runner";
import { refitContractFrom, rigRefitContractFrom } from "@factory-stations-lib/clothing-refit-contract";

export const CLOTHING_CONSUME_STAGE_REL =
  "packages/openclinxr/factory-stations/src/clothing_consume/fit_stage.py";

export const RIG_REFIT_STAGE_REL =
  "packages/openclinxr/factory-stations/src/clothing_consume/rig_refit_stage.py";

export function planClothingConsume(input: unknown): StationPlanResult {
  return planFromCatalog("clothing_consume", input, (value) => ({
    actorId: value["actorId"],
    mhcloPath: value["mhcloPath"],
    ...refitContractFrom(value),
    ...rigRefitContractFrom(value),
    bakerId:
      value["refitGlbPath"] !== undefined || value["refitReportPath"] !== undefined
        ? "rig_refit_stage"
        : "makeclothes_fit_stage",
    stageId:
      value["refitGlbPath"] !== undefined || value["refitReportPath"] !== undefined
        ? "rig_refit_stage"
        : "makeclothes_fit_stage",
    stageScript: path.join(
      repoRoot(),
      value["refitGlbPath"] !== undefined || value["refitReportPath"] !== undefined
        ? RIG_REFIT_STAGE_REL
        : CLOTHING_CONSUME_STAGE_REL,
    ),
    stageScriptRel:
      value["refitGlbPath"] !== undefined || value["refitReportPath"] !== undefined
        ? RIG_REFIT_STAGE_REL
        : CLOTHING_CONSUME_STAGE_REL,
    processIsolation: "fresh_subprocess",
  }));
}

export type ClothingConsumeRunOptions = {
  blender: string;
  /** Blender spawn override (tests capture the command line instead of spawning). */
  spawnBlenderProcess?: typeof spawnBlenderProcess;
  garmentObj: string;
  mhBaseObj: string;
  outGlb: string;
  outGradePng: string;
  report: string;
  garmentMeshName: string;
  annyObj?: string;
  // Refit contract passthrough to fit_stage.py flags (all optional).
  // bodyDefinition is JSON { macros?, statureTargetM?, bodyAssetId? }; the baker
  // builds the actor's body from it instead of the station-default body.
  garmentSourceHash?: string;
  bodyIdentity?: string;
  bindingTopologyId?: string;
  bodyDefinition?: string;
  licenseToken?: string;
  licenseSource?: string;
  skinTone?: string;
  extraStageFlags?: string[];
  cwd?: string;
  timeoutMs?: number;
};

/**
 * Unique spawn of fit_stage.py. Tests must call plan(), not run().
 */
export async function runClothingConsume(
  input: unknown,
  options: ClothingConsumeRunOptions,
): Promise<Record<string, unknown>> {
  const planned = planClothingConsume(input);
  if (planned.issues !== undefined) {
    throw new Error(planned.issues.map((issue) => issue.message).join("; "));
  }
  // The plan routes refit inputs (refitGlbPath/refitReportPath, with the
  // clip-source field marking an animated subject) to the rig-refit stage:
  // run through the rig dispatch instead of the fit-stage argv.
  if (String(planned.plan["stageId"]) === "rig_refit_stage") {
    const planText = (key: string): string | undefined =>
      typeof planned.plan[key] === "string" ? String(planned.plan[key]) : undefined;
    const planMhclo = planText("mhcloPath");
    const planClip = planText("clipSourceGlbPath");
    return runRigRefit(input, {
      blender: options.blender,
      ...(options.spawnBlenderProcess === undefined ? {} : { spawnBlenderProcess: options.spawnBlenderProcess }),
      refitGlb: planText("refitGlbPath") ?? "",
      refitReport: planText("refitReportPath") ?? "",
      bodyDefinition: options.bodyDefinition ?? planText("bodyDefinition") ?? "",
      outGlb: options.outGlb,
      report: options.report,
      ...(planMhclo === undefined ? {} : { mhclo: planMhclo }),
      ...(planClip === undefined ? {} : { clipSourceGlb: planClip }),
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
      ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    });
  }
  const stageScript = String(planned.plan["stageScript"]);
  if (!existsSync(stageScript)) {
    throw new Error(`fit stage script missing: ${stageScript}`);
  }
  const mhcloPath = String(planned.plan["mhcloPath"]);
  const blenderArgs = [
    "--background",
    "--python",
    stageScript,
    "--",
    "--mhclo",
    mhcloPath,
    "--garment-obj",
    options.garmentObj,
    "--mh-base-obj",
    options.mhBaseObj,
    "--out-glb",
    options.outGlb,
    "--out-grade-png",
    options.outGradePng,
    "--report",
    options.report,
    ...(options.extraStageFlags ?? []),
    "--garment-mesh-name",
    options.garmentMeshName,
  ];
  if (options.annyObj) blenderArgs.push("--anny-obj", options.annyObj);
  // Plan-carried refit contract: options override, plan fills the rest.
  const flagFrom = (opt: string | undefined, key: string): string | undefined =>
    opt !== undefined ? opt : (typeof planned.plan[key] === "string" ? String(planned.plan[key]) : undefined);
  const garmentSourceHash = flagFrom(options.garmentSourceHash, "garmentSourceHash");
  const bodyIdentity = flagFrom(options.bodyIdentity, "bodyIdentity");
  const bindingTopologyId = flagFrom(options.bindingTopologyId, "bindingTopologyId");
  const bodyDefinition = flagFrom(options.bodyDefinition, "bodyDefinition");
  const skinTone = flagFrom(options.skinTone, "skinTone");
  if (garmentSourceHash !== undefined) blenderArgs.push("--garment-source-hash", garmentSourceHash);
  if (bodyIdentity !== undefined) blenderArgs.push("--body-identity", bodyIdentity);
  if (bindingTopologyId !== undefined) blenderArgs.push("--binding-topology-id", bindingTopologyId);
  if (bodyDefinition !== undefined) blenderArgs.push("--body-definition", bodyDefinition);
  if (skinTone !== undefined) blenderArgs.push("--skin-tone", skinTone);
  if (options.licenseToken !== undefined) blenderArgs.push("--license-token", options.licenseToken);
  if (options.licenseSource !== undefined) blenderArgs.push("--license-source", options.licenseSource);

  const cwd = options.cwd ?? repoRoot();
  const result = await (options.spawnBlenderProcess ?? spawnBlenderProcess)(options.blender, blenderArgs, {
    cwd,
    timeoutMs: options.timeoutMs ?? 600_000,
  });
  if (result.code === 0) {
    stampGarmentProvenance(options.outGlb, cwd);
  }
  return {
    stationId: "clothing_consume",
    stageScript,
    blenderExit: result.code,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

const GARMENT_PROVENANCE_STAMP_REL =
  "tools/openclinxr/asset-pipeline/makeclothes/garment-provenance-stamp.ts";

/** Post-export: persist sourceMhclo extras. Does not reimplement the stamp (D1). */
function stampGarmentProvenance(outGlb: string, cwd: string): void {
  const station = path.join(repoRoot(), GARMENT_PROVENANCE_STAMP_REL);
  const stamped = spawnSync("pnpm", ["exec", "tsx", station, outGlb], {
    cwd,
    encoding: "utf8",
  });
  if (stamped.status !== 0) {
    throw new Error(
      `garment-provenance-stamp failed on ${outGlb}: ${stamped.stderr || stamped.stdout}`,
    );
  }
}

export type RigRefitRunOptions = {
  blender: string;
  /** Blender spawn override (tests capture the command line instead of spawning). */
  spawnBlenderProcess?: typeof spawnBlenderProcess;
  refitGlb: string;
  refitReport: string;
  bodyDefinition: string;
  outGlb: string;
  report: string;
  mhclo?: string;
  clipSourceGlb?: string;
  cwd?: string;
  timeoutMs?: number;
};

/**
 * Unique spawn of rig_refit_stage.py. Tests must call plan(), not run().
 * Consumes a refit report + GLB and the actor's body definition; binds the
 * refitted garment to the actor's armature and extends the station report
 * with the rigging block (joint count, weight source per mesh, clips carried).
 * Refuses on incompatible skeleton rather than shipping a mislabeled static.
 */
export async function runRigRefit(
  input: unknown,
  options: RigRefitRunOptions,
): Promise<Record<string, unknown>> {
  const planned = planClothingConsume(input);
  if (planned.issues !== undefined) {
    throw new Error(planned.issues.map((issue) => issue.message).join("; "));
  }
  const stageId = String(planned.plan["stageId"]);
  if (stageId !== "rig_refit_stage") {
    throw new Error(
      "runRigRefit requires refitGlbPath + refitReportPath on the plan input (rig_refit_stage)",
    );
  }
  const stageScript = String(planned.plan["stageScript"]);
  if (!existsSync(stageScript)) {
    throw new Error(`rig refit stage script missing: ${stageScript}`);
  }
  const mhcloPath = String(planned.plan["mhcloPath"]);
  const planRefitGlb =
    typeof planned.plan["refitGlbPath"] === "string" ? String(planned.plan["refitGlbPath"]) : undefined;
  const planRefitReport =
    typeof planned.plan["refitReportPath"] === "string" ? String(planned.plan["refitReportPath"]) : undefined;
  const planClip =
    typeof planned.plan["clipSourceGlbPath"] === "string" ? String(planned.plan["clipSourceGlbPath"]) : undefined;
  const blenderArgs = [
    "--background",
    "--python",
    stageScript,
    "--",
    "--refit-glb",
    options.refitGlb || planRefitGlb || "",
    "--refit-report",
    options.refitReport || planRefitReport || "",
    "--body-definition",
    options.bodyDefinition,
    "--mhclo",
    options.mhclo ?? mhcloPath,
    "--out-glb",
    options.outGlb,
    "--report",
    options.report,
  ];
  const clipSource = options.clipSourceGlb ?? planClip;
  if (clipSource) blenderArgs.push("--clip-source-glb", clipSource);
  const result = await (options.spawnBlenderProcess ?? spawnBlenderProcess)(options.blender, blenderArgs, {
    cwd: options.cwd ?? repoRoot(),
    timeoutMs: options.timeoutMs ?? 600_000,
  });
  return {
    stationId: "clothing_consume",
    stageScript,
    stageId,
    blenderExit: result.code,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

export const clothingConsumeRunner: StationRunner = {
  stationId: "clothing_consume",
  validate: (value) => factoryStationSchemas.clothing_consume["~standard"].validate(value),
  plan: planClothingConsume,
  run: (value, options) => runClothingConsume(value, {
    blender: "blender",
    garmentObj: "",
    mhBaseObj: "",
    outGlb: "",
    outGradePng: "",
    report: "",
    garmentMeshName: "",
    ...(options as ClothingConsumeRunOptions | undefined),
  }),
};
