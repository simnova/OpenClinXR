/**
 * CLI: headless mouth-geometry evaluation for one GLB + cue track.
 *
 * Run: pnpm exec tsx tools/openclinxr/mouth-solver/evaluate.ts
 *   --glb <path> --track <metrics.json> --out <json>
 * Probe: pnpm exec tsx tools/openclinxr/mouth-solver/evaluate.ts --probe [--glb <path>]
 *   Static morph response per viseme at its runtime jaw angle (ms, no drive).
 * Diagnostics: add --diagnostics to --probe or to an evaluate run to also
 *   print the verifier diagnostic sections (lip-rounding extent, tongue
 *   channel + aa mechanism, upper-incisor display; the evaluate run adds
 *   the ground-truth dy gate verdict).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  AA_MECHANISM_POSES,
  DY_GATE_RULE,
  apertureHeightMm,
  assertGroundTruthDyGate,
  assertPositiveSpan,
  evaluate,
  jawAngleVsBindQuat,
  loadHeadlessScene,
  lowerArchIndices,
  lowerDropMm,
  measureTeethAaContribution,
  narrowPct,
  pickLateral10,
  pickMidline,
  poseAndMeasureTongue,
  probePremise,
  probeTongueAaMechanism,
  probeTongueRest,
  probeUpperIncisorDisplay,
  readEvaluatorTrack,
  roundingGatePasses,
  tongueTipMinusIncisor,
  upperRiseMm,
  widthMm,
  type AaMechanismPose,
  type AaMechanismPoseRow,
  type AaMechanismReport,
  type JointWeight,
  type Lateral10,
  type LipPurseTable,
  type Midline,
  type TeethAaContribution,
  type TonguePose,
  type TonguePoseRow,
  type UpperIncisorDisplay,
  type Vec3Mm,
} from "@openclinxr/station-mouth-verifier";

const DEFAULT_GLB = "apps/ui-xr/public/generated-humanoids/mpfb-peds-parent-aisha.glb";

function flag(name: string, fallback?: string): string {
  const index = process.argv.indexOf(name);
  const value = index >= 0 ? process.argv[index + 1] : undefined;
  if (!value || value.startsWith("--")) {
    if (fallback !== undefined) return fallback;
    throw new Error(`missing ${name} <value>`);
  }
  return value;
}

/** B1 pick purse table (cap55), the table the lip-rounding B1 test gates on. */
const DIAG_PURSE_TABLE: LipPurseTable = [
  { viseme: "O", key: "mouth-pursing", weight: 0.5, source: "mouth-solver --diagnostics B1 pick (cap55)" },
  { viseme: "O", key: "mouth-protusion", weight: 0, source: "mouth-solver --diagnostics B1 pick (cap55)" },
  { viseme: "U", key: "mouth-pursing", weight: 0.5, source: "mouth-solver --diagnostics B1 pick (cap55)" },
  { viseme: "U", key: "mouth-protusion", weight: 0, source: "mouth-solver --diagnostics B1 pick (cap55)" },
];

/** Verifier diagnostic report sections for one GLB (the --diagnostics flag). */
async function printDiagnostics(glbPath: string): Promise<void> {
  const scene = await loadHeadlessScene(glbPath);
  const lateral: Lateral10 = pickLateral10(scene);
  const midline: Midline = pickMidline(scene);
  console.log("diagnostics lip-rounding (lateral-10 width mm, narrow % vs E, driver on):");
  let narrowO = 0;
  let narrowU = 0;
  for (const ph of ["E", "O", "U"] as const) {
    const narrow = narrowPct(scene, lateral, ph, "on");
    if (ph === "O") narrowO = narrow;
    if (ph === "U") narrowU = narrow;
    console.log(
      `  ${ph} width=${widthMm(scene, lateral, ph, "on")} narrow=${narrow} ` +
        `aperture=${apertureHeightMm(scene, midline, ph, "on")}`,
    );
  }
  console.log(
    `  E width asserted=${assertPositiveSpan(widthMm(scene, lateral, "E", "on"))} mm ` +
      `gate(O,U>=15)=${roundingGatePasses(narrowO, narrowU)}`,
  );
  console.log(
    `  purse O drop=${lowerDropMm(scene, midline, "O", DIAG_PURSE_TABLE)} rise=${upperRiseMm(scene, midline, "O", DIAG_PURSE_TABLE)} ` +
      `U drop=${lowerDropMm(scene, midline, "U", DIAG_PURSE_TABLE)} rise=${upperRiseMm(scene, midline, "U", DIAG_PURSE_TABLE)}`,
  );

  console.log("diagnostics tongue-channel (bind/sil/aa, mm):");
  const tonguePoses: TonguePose[] = ["bind", "sil", "aa"];
  for (const pose of tonguePoses) {
    const posed = await loadHeadlessScene(glbPath);
    const row: TonguePoseRow = poseAndMeasureTongue(posed, pose);
    console.log(
      `  ${row.pose} tip=${row.tongueTipZMm} crown=${row.crownFrontZMm} diff=${row.tongueTipMinusIncisorZMm} ` +
        `verts=${row.tongueVerts}/${row.archVerts} target=${row.activeTargetName ?? "none"} jaw=${row.jawOpenRadians}`,
    );
    if (pose === "aa") {
      const direct = tongueTipMinusIncisor(posed, lowerArchIndices(posed.teeth, posed.jawBone));
      console.log(`  aa direct tip=${direct.tongueTipZMm} crown=${direct.crownFrontZMm} diff=${direct.diffMm}`);
    }
  }

  const report: AaMechanismReport = await probeTongueAaMechanism(glbPath);
  console.log("diagnostics tongue-aa-mechanism:");
  const mechanismPoses: AaMechanismPose[] = [...AA_MECHANISM_POSES];
  for (const pose of mechanismPoses) {
    const row: AaMechanismPoseRow = pose === "bind" ? report.bind : report.aa;
    const joints: JointWeight[] = row.tipTopJoints;
    const tip: Vec3Mm = row.tipPosMm;
    const crown: Vec3Mm = row.crownPosMm;
    console.log(
      `  ${pose} jawAngle=${row.jawAngleRad} jawDrive=${row.jawDriveRad} tipIdx=${row.tipIndex} tip=${tip} ` +
        `joints=${joints.map((joint) => `${joint.joint}:${joint.weight}`).join(",")} ` +
        `crownIdx=${row.crownIndex} crown=${crown} crownJoint=${row.crownDominantJoint} ` +
        `teethTargets=${row.teethTargetNames.length} bodyAa=${row.bodyAaKeys.join(",")}`,
    );
  }
  const contrib: TeethAaContribution = await measureTeethAaContribution(glbPath);
  console.log(
    `  teethAa present=${contrib.present} shipped=${contrib.shippedDispDiffZ} ` +
      `zeroed=${contrib.zeroedDispDiffZ} contribution=${contrib.contribution}`,
  );
  const jawScene = await loadHeadlessScene(glbPath);
  const bindQuat = jawScene.jawBone.quaternion.clone();
  poseAndMeasureTongue(jawScene, "aa");
  console.log(`  jawAngleVsBindQuat(aa)=${jawAngleVsBindQuat(jawScene, bindQuat)} rad`);

  console.log("diagnostics upper-incisor-display (mm, positive = crown shows):");
  for (const phoneme of ["AA", "E"] as const) {
    const display: UpperIncisorDisplay = await probeUpperIncisorDisplay(glbPath, phoneme);
    console.log(
      `  ${phoneme} central=${display.centralDisplayMm} lateral=${display.lateralDisplayMm} ` +
        `canine=${display.canineDisplayMm} edgeY=${display.upperEdgeYMm} edgeZ=${display.upperEdgeZMm} ` +
        `crownH=${display.crownHeightMm} raiseL-R=${display.lipRaiseLMinusRMm} verts=${JSON.stringify(display.bandVerts)}`,
    );
  }
}

async function main(): Promise<void> {
  if (process.argv.includes("--tongue-probe")) {
    const glbIndex = process.argv.indexOf("--glb");
    const probeGlb = glbIndex >= 0 ? process.argv[glbIndex + 1] : undefined;
    if (!probeGlb || probeGlb.startsWith("--")) {
      console.error("usage: evaluate.ts --tongue-probe --glb <path> (no default actor)");
      process.exit(1);
    }
    const { rows, wallMs } = await probeTongueRest(probeGlb);
    console.log("pose tongueTipZ crownFrontZ tipMinusIncisorZ tongueVerts archVerts activeTarget jawRadians (mm, mm, mm, count, count, name, rad)");
    for (const row of rows) {
      console.log(
        `${row.pose} ${row.tongueTipZMm} ${row.crownFrontZMm} ${row.tongueTipMinusIncisorZMm} ` +
          `${row.tongueVerts} ${row.archVerts} ${row.activeTargetName ?? "none"} ${row.jawOpenRadians}`,
      );
    }
    console.log(`wall clock: ${wallMs} ms`);
    return;
  }
  if (process.argv.includes("--probe")) {
    const probeGlb = flag("--glb", DEFAULT_GLB);
    const { rows, visemes, wallMs } = await probePremise(probeGlb);
    console.log("viseme jawDeg lipOuterZ rimZ teethLowerZ teethUpperZ rimJawShare teethJawShare (mm, 0..1)");
    for (const row of rows) {
      console.log(
        `${row.viseme} ${row.jawDegrees} ${row.lipOuterZMm} ${row.rimZMm} ` +
          `${row.teethLowerZMm} ${row.teethUpperZMm} ${row.rimJawShare} ${row.teethJawShare}`,
      );
    }
    console.log(`visemes present: ${visemes.join(",")}`);
    console.log(`wall clock: ${wallMs} ms`);
    if (process.argv.includes("--diagnostics")) {
      await printDiagnostics(probeGlb);
    }
    return;
  }
  const glbPath = flag("--glb");
  const trackPath = flag("--track");
  const outPath = flag("--out");
  const track = readEvaluatorTrack(trackPath);
  const { output } = await evaluate(glbPath, track);
  output.trackPath = trackPath;
  mkdirSync(path.dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(output, null, 2)}\n`);

  const summary = output.summary;
  const range = summary.forwardGapHeadLocalMaxMm - summary.forwardGapHeadLocalMinMm;
  console.log(`frames: ${summary.frames}`);
  console.log(
    `forward gap head-local mm: min ${summary.forwardGapHeadLocalMinMm} max ${summary.forwardGapHeadLocalMaxMm} ` +
      `mean ${summary.forwardGapHeadLocalMeanMm} std ${summary.forwardGapHeadLocalStdMm} range ${Math.round(range * 1e6) / 1e6}`,
  );
  console.log(
    `"now" frames (${summary.nowVisemes.join("+")} ${summary.nowFrames[0]}-${summary.nowFrames[summary.nowFrames.length - 1]}): ` +
      `mean forward gap ${summary.nowForwardGapMeanMm} mm`,
  );
  for (const point of summary.nowGapSeries) {
    console.log(
      `  f=${point.frame} t=${point.timeS}s ${point.viseme ?? "none"} gap=${point.forwardGapHeadLocalMm} mm`,
    );
  }
  console.log(`penetration frames: ${summary.penetrationFrames}`);
  console.log(
    `rim gap head-local mm (${summary.rimVertCount} rim verts): min ${summary.rimGapHeadLocalMinMm} ` +
      `max ${summary.rimGapHeadLocalMaxMm} mean ${summary.rimGapHeadLocalMeanMm} now-min ${summary.rimGapNowMinMm}`,
  );
  console.log(
    `ground truth dy: median ${summary.groundTruthDyMedianCropPx} px, max ${summary.groundTruthDyMaxCropPx} px ` +
      `(gate median <= 2, max <= 5)`,
  );
  console.log(
    `ground truth dx (recorded): median ${summary.groundTruthDxMedianCropPx} px, max ${summary.groundTruthDxMaxCropPx} px ` +
      `over ${summary.groundTruthFrames} frames (n >= 20)`,
  );
  console.log("upper displacement by viseme (head-local max mm):");
  for (const [viseme, maxMm] of Object.entries(summary.upperDisplacementByVisemeMaxHeadLocalMm).sort()) {
    console.log(`  ${viseme}: ${maxMm}`);
  }
  console.log(`wall clock: ${summary.wallClockMs} ms`);
  console.log(`wrote ${outPath}`);
  if (process.argv.includes("--diagnostics")) {
    try {
      assertGroundTruthDyGate(
        summary.groundTruthDyBiasCropPx,
        summary.groundTruthDyDetrendedMedianCropPx,
        summary.groundTruthDyDetrendedMaxCropPx,
      );
      console.log(`dy gate ${DY_GATE_RULE}: PASS`);
    } catch (error: unknown) {
      console.log(`dy gate ${DY_GATE_RULE}: FAIL ${error instanceof Error ? error.message : String(error)}`);
    }
    await printDiagnostics(glbPath);
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
