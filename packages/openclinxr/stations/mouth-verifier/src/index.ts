/**
 * Shared mouth-station verifier: headless scene posing, runtime drive, capture
 * projection, premise probe and the ground-truth dy gate.
 *
 * The verifier measures the seated asset against the step3 fixed capture and
 * gates the projection; it imports measures and thresholds from the objective
 * only, never the executor or a solver [inv:R2][MADR 0061 role rules].
 *
 * The diagnostic measures (lip rounding extent, tongue aa mechanism and
 * channel, upper-incisor display) are published for the mouth-solver CLI's
 * `--diagnostics` report sections; the tests drive the same scene-taking
 * functions the report prints.
 */

export { evaluate } from "./evaluator.js";
export type { HeadFocusCamera, HeadlessMesh, HeadlessScene } from "./headless-scene.js";
export { headFocusCamera, loadHeadlessScene } from "./headless-scene.js";

export { probePremise } from "./probe.js";
export {
  probeTongueRest,
} from "./tongue-channel.js";

/** Ground-truth dy gate (bounds from the objective package). */
export { assertGroundTruthDyGate, DY_GATE_RULE } from "./gates.js";

/** Diagnostic probes (mouth-solver CLI --diagnostics report). */
export { probeUpperIncisorDisplay } from "./diagnostics.js";
export {
  apertureHeightMm,
  assertPositiveSpan,
  lowerDropMm,
  narrowPct,
  pickLateral10,
  pickMidline,
  roundingGatePasses,
  upperRiseMm,
  widthMm,
} from "./lip-rounding-extent.js";
export type { Lateral10, LipPurseTable, Midline } from "./lip-rounding-extent.js";
export { measureUpperIncisorDisplay } from "./upper-incisor-display.js";
export type { UpperIncisorDisplay } from "./upper-incisor-display.js";
export {
  AA_MECHANISM_POSES,
  jawAngleVsBindQuat,
  measureTeethAaContribution,
  probeTongueAaMechanism,
} from "./tongue-aa-mechanism.js";
export type {
  AaMechanismPose,
  AaMechanismPoseRow,
  AaMechanismReport,
  JointWeight,
  TeethAaContribution,
  Vec3Mm,
} from "./tongue-aa-mechanism.js";
export { lowerArchIndices, poseAndMeasureTongue, tongueTipMinusIncisor } from "./tongue-channel.js";
export type { TonguePose, TonguePoseRow } from "./tongue-channel.js";

export { readEvaluatorTrack } from "./track.js";
