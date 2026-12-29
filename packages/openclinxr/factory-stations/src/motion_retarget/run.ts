import { existsSync } from "node:fs";
import path from "node:path";
import { factoryStationSchemas } from "@openclinxr/factory-station-core/catalog";
import { repoRoot } from "@openclinxr/factory-station-core/runner";
import { planFromCatalog, type StationPlanResult, type StationRunner } from "@openclinxr/factory-station-core/runner";
import { spawnBlenderProcess } from "@openclinxr/factory-station-core/runner";
import { gateWalkClip, MPFB_WALK_JOINTS, sampleWalkClip } from "@factory-stations-lib/walk-gate";
import type { WalkGateJoints, WalkGateReport } from "@factory-stations-lib/walk-gate";
import { evaluateMovementGate, type MovementGateJointPair } from "@factory-stations-lib/movement-gate";

export const MOTION_RETARGET_STAGE_REL =
  "packages/openclinxr/factory-stations/src/motion_retarget/motion_bind_stage.py";

export function planMotionRetarget(input: unknown): StationPlanResult {
  return planFromCatalog("motion_retarget", input, (value) => ({
    actorId: value["actorId"],
    clipId: value["clipId"],
    bakerId: "motion_bind_stage",
    stageId: "motion_bind_stage",
    stageScript: path.join(repoRoot(), MOTION_RETARGET_STAGE_REL),
    stageScriptRel: MOTION_RETARGET_STAGE_REL,
    adapter: "@openclinxr/motion-compiler",
    processIsolation: "fresh_subprocess",
  }));
}

export type MotionRetargetRunOptions = {
  blender: string;
  extraArgs: string[];
  cwd?: string;
  timeoutMs?: number;
  /**
   * Optional post-bind symmetry gate (walk clips only). When set and the bind exits 0,
   * the station samples the bound output GLB and attaches the gate report. Absent by
   * default: existing callers see byte-identical behavior. A gate sampling failure is
   * recorded, never thrown.
   */
  symmetryGate?: MotionRetargetSymmetryGate;
  /**
   * Optional movement-agnostic bind-fidelity gate on the clip just made.
   * When set and the bind exits 0, the station samples the source clip and
   * the bound output and attaches the gate report to the result record.
   * Report only: a failed gate is a warning in the record, never a refusal,
   * and a sampling failure is recorded, never thrown.
   */
  movementGate?: MotionRetargetMovementGate;
};

/** Optional post-bind symmetry gate input: which bound clip to sample and with what joints. */
export type MotionRetargetSymmetryGate = {
  outputGlb: string;
  clipName: string;
  joints?: WalkGateJoints;
};

/** Optional movement-gate input: the source clip sampled against the bound output. */
export type MotionRetargetMovementGate = {
  sourceGlb: string;
  sourceClip: string;
  boundGlb: string;
  /** Bound clip name; defaults to the source clip name. */
  clipName?: string;
  joints?: WalkGateJoints;
  /** Compared joints; both default to the limb joints of the shared MPFB rig. */
  pairs?: MovementGateJointPair[];
  sourceRoot?: string;
  boundRoot?: string;
  boundScale?: number;
  looping?: boolean;
};

const MPFB_LIMB_PAIRS: MovementGateJointPair[] = ["upperleg01", "lowerleg01", "foot", "upperarm01", "lowerarm01"].flatMap((stem) =>
  ["L", "R"].map((side) => ({ source: `${stem}.${side}`, bound: `${stem}.${side}` })),
);

/** Unique spawn of motion_bind_stage.py. Tests must call plan(), not run(). */
export async function runMotionRetarget(input: unknown, options: MotionRetargetRunOptions): Promise<Record<string, unknown>> {
  const planned = planMotionRetarget(input);
  if (planned.issues !== undefined) {
    throw new Error(planned.issues.map((issue) => issue.message).join("; "));
  }
  const stageScript = String(planned.plan["stageScript"]);
  if (!existsSync(stageScript)) {
    throw new Error(`motion bind stage script missing: ${stageScript}`);
  }
  const result = await spawnBlenderProcess(
    options.blender,
    ["--background", "--python", stageScript, "--", ...options.extraArgs],
    { cwd: options.cwd ?? repoRoot(), timeoutMs: options.timeoutMs ?? 300_000 },
  );
  const out: Record<string, unknown> = { stationId: "motion_retarget", stageScript, blenderExit: result.code, stdout: result.stdout, stderr: result.stderr };
  if (options.symmetryGate && result.code === 0) {
    try {
      const report: WalkGateReport = await gateWalkClip({
        glbPath: options.symmetryGate.outputGlb,
        clipName: options.symmetryGate.clipName,
        joints: options.symmetryGate.joints ?? MPFB_WALK_JOINTS,
      });
      out["symmetryGate"] = report;
    } catch (err) {
      out["symmetryGateError"] = err instanceof Error ? err.message : String(err);
    }
  }
  if (options.movementGate && result.code === 0) {
    try {
      const joints = options.movementGate.joints ?? MPFB_WALK_JOINTS;
      const boundClip = options.movementGate.clipName ?? options.movementGate.sourceClip;
      const source = await sampleWalkClip({ glbPath: options.movementGate.sourceGlb, clipName: options.movementGate.sourceClip, joints });
      const bound = await sampleWalkClip({ glbPath: options.movementGate.boundGlb, clipName: boundClip, joints });
      out["movementGate"] = evaluateMovementGate({
        source: source.sample,
        bound: bound.sample,
        pairs: options.movementGate.pairs ?? MPFB_LIMB_PAIRS,
        sourceRoot: options.movementGate.sourceRoot ?? joints.root,
        boundRoot: options.movementGate.boundRoot ?? joints.root,
        boundScale: options.movementGate.boundScale ?? joints.scale,
        looping: options.movementGate.looping ?? true,
        provenance: {
          sourceGlb: options.movementGate.sourceGlb,
          sourceClip: options.movementGate.sourceClip,
          boundGlb: options.movementGate.boundGlb,
          boundClip,
        },
      });
    } catch (err) {
      out["movementGateError"] = err instanceof Error ? err.message : String(err);
    }
  }
  return out;
}

export const motionRetargetRunner: StationRunner = {
  stationId: "motion_retarget",
  validate: (value) => factoryStationSchemas.motion_retarget["~standard"].validate(value),
  plan: planMotionRetarget,
  run: (value) => runMotionRetarget(value, { blender: "blender", extraArgs: [] }),
};
