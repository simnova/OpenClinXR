/**
 * Map compact GNM expression channels onto Anny/MPFB2 face morph targets.
 *
 * Purpose: pure morph-weight mapping/application so a GNM channel record
 * can drive (and release) the corresponding Anny/MPFB2 face targets.
 *
 * claimScope: morph-weight mapping only.
 * notEvidenceFor: clinical affect, visual quality.
 */

import type { GnmExpressionChannel } from "./gnm-expression-runtime.js";
import { MOUTH_OPEN_CAP } from "@xr-dialogue-lib/viseme-core";

/** Every MPFB2 face morph target written by this mapping (legacy jaw excluded). */
export const ANNY_MPFB_FACE_MORPH_TARGETS: readonly string[] = [
  "eyebrows-left-inner-up",
  "eyebrows-right-inner-up",
  "eyebrows-left-extern-up",
  "eyebrows-right-extern-up",
  "eyebrows-left-up",
  "eyebrows-right-up",
  "eyebrows-left-down",
  "eyebrows-right-down",
  "eye-left-opened-up",
  "eye-right-opened-up",
  "eye-left-slit",
  "eye-right-slit",
  "eye-left-closure",
  "eye-right-closure",
  "mouth-upward-retraction",
  "nose-compression-uncompress",
  "nose-left-elevation",
  "mouth-elevation",
  "mouth-corner-puller",
  "mouth-depression-retraction",
  "mouth-depression-retraction.001",
  "mouth-compression",
  "mouth-pursing",
  "mouth-protusion",
  "mouth-open",
  "viseme_aa",
  "mouth-eversion",
  "mouth-part-later",
  "mouth-retraction",
  "neck-platysma",
];

const LEGACY_MOUTH_OPEN_TARGET = "openclinxr_mouth_open";

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function isValidMorphIndex(index: unknown, influencesLength: number): index is number {
  return typeof index === "number" && Number.isInteger(index) && index >= 0 && index < influencesLength;
}

function sanitizeChannel(
  input: Readonly<Record<string, number>> | null | undefined,
  channel: GnmExpressionChannel,
): number {
  if (!input || !Object.hasOwn(input, channel)) {
    return 0;
  }
  const value = input[channel];
  return typeof value === "number" && Number.isFinite(value) ? clamp01(value) : 0;
}

function eyeClosureFromEyesClose(eyesClose: number): number {
  // Partial closure is emotional squint, near-full closure is a blink.
  return eyesClose < 0.8 ? 0.45 * eyesClose : 1 - (1 - eyesClose) * 3.2;
}

/** True iff the dictionary has an own key this transfer can write (incl. legacy jaw). */
export function hasAnnyMpfbFaceMorphs(
  morphDict: Record<string, number> | undefined | null,
): boolean {
  if (!morphDict) {
    return false;
  }
  if (Object.hasOwn(morphDict, LEGACY_MOUTH_OPEN_TARGET)) {
    return true;
  }
  return ANNY_MPFB_FACE_MORPH_TARGETS.some((target) => Object.hasOwn(morphDict, target));
}

/**
 * Resolve Anny/MPFB2 morph weights from compact GNM channel weights.
 * Always returns every mapped key (zero when undriven); never mutates input.
 */
export function resolveAnnyMpfbWeightsFromGnm(
  gnmWeights: Readonly<Record<string, number>> | null | undefined,
): Record<string, number> {
  const brow_inner_raise = sanitizeChannel(gnmWeights, "brow_inner_raise");
  const brow_outer_raise = sanitizeChannel(gnmWeights, "brow_outer_raise");
  const brow_lower = sanitizeChannel(gnmWeights, "brow_lower");
  const upper_lid_raise = sanitizeChannel(gnmWeights, "upper_lid_raise");
  const lid_tighten = sanitizeChannel(gnmWeights, "lid_tighten");
  const eyes_close = sanitizeChannel(gnmWeights, "eyes_close");
  const cheek_raise = sanitizeChannel(gnmWeights, "cheek_raise");
  const nose_wrinkle_upper_lip_raise = sanitizeChannel(gnmWeights, "nose_wrinkle_upper_lip_raise");
  const lip_corner_pull = sanitizeChannel(gnmWeights, "lip_corner_pull");
  const lip_corner_depress = sanitizeChannel(gnmWeights, "lip_corner_depress");
  const lip_press = sanitizeChannel(gnmWeights, "lip_press");
  const lip_funnel_pucker = sanitizeChannel(gnmWeights, "lip_funnel_pucker");
  const jaw_drop = sanitizeChannel(gnmWeights, "jaw_drop");
  const lower_lip_depress = sanitizeChannel(gnmWeights, "lower_lip_depress");
  const lip_stretch = sanitizeChannel(gnmWeights, "lip_stretch");
  const chin_raise = sanitizeChannel(gnmWeights, "chin_raise");

  const innerRaise = brow_inner_raise * (1 - 0.35 * brow_lower);
  const outerRaise = brow_outer_raise * (1 - 0.35 * brow_lower);
  const cornerPull = Math.max(0, lip_corner_pull - 0.5 * lip_corner_depress);
  const cornerDepress = Math.max(0, lip_corner_depress - 0.5 * lip_corner_pull);
  const lidOpen = upper_lid_raise * (1 - eyes_close);
  const slit = Math.max(0.5 * lid_tighten, 0.25 * cheek_raise) * (1 - eyes_close);
  const jaw = Math.min(jaw_drop, MOUTH_OPEN_CAP);

  return {
    "eyebrows-left-inner-up": 0.7 * innerRaise,
    "eyebrows-right-inner-up": 0.7 * innerRaise,
    "eyebrows-left-extern-up": outerRaise,
    "eyebrows-right-extern-up": outerRaise,
    "eyebrows-left-up": 0.6 * outerRaise,
    "eyebrows-right-up": 0.6 * outerRaise,
    "eyebrows-left-down": 0.6 * brow_lower,
    "eyebrows-right-down": 0.6 * brow_lower,
    "eye-left-opened-up": lidOpen,
    "eye-right-opened-up": lidOpen,
    "eye-left-slit": slit,
    "eye-right-slit": slit,
    "eye-left-closure": eyeClosureFromEyesClose(eyes_close),
    "eye-right-closure": eyeClosureFromEyesClose(eyes_close),
    "mouth-upward-retraction": 0.35 * cheek_raise,
    "nose-compression-uncompress": 0.45 * nose_wrinkle_upper_lip_raise,
    // Left side only (up to 3.3 mm), no right counterpart: never driven.
    "nose-left-elevation": 0,
    "mouth-elevation": Math.max(0.22 * nose_wrinkle_upper_lip_raise, 0.25 * chin_raise),
    "mouth-corner-puller": 0.7 * cornerPull,
    "mouth-depression-retraction": 0.45 * cornerDepress,
    // Identical duplicate of mouth-depression-retraction (0.0 mm apart); driving both overdrives the frown 1.7x.
    "mouth-depression-retraction.001": 0,
    "mouth-compression": lip_press,
    "mouth-pursing": 0.5 * lip_funnel_pucker,
    "mouth-protusion": 0.35 * lip_funnel_pucker,
    "mouth-open": jaw,
    viseme_aa: 0.65 * jaw,
    [LEGACY_MOUTH_OPEN_TARGET]: jaw,
    "mouth-eversion": 0.22 * lower_lip_depress,
    "mouth-part-later": 0.18 * lower_lip_depress,
    "mouth-retraction": 0.75 * lip_stretch,
    "neck-platysma": 0.35 * chin_raise,
  };
}

/** Next-lower float32 below `value` (bit decrement; positive values are monotonic). */
function stepDownFloat32(value: number): number {
  const buffer = new ArrayBuffer(4);
  const view = new DataView(buffer);
  view.setFloat32(0, value);
  const bits = view.getUint32(0);
  if (bits > 0) {
    view.setUint32(0, bits - 1);
  }
  return view.getFloat32(0);
}

/**
 * Write GNM expression weights onto an Anny/MPFB2 mesh morph pair.
 * Writes every mapped target present (incl. zeros) except that exactly one
 * jaw target is written per mesh, by priority mouth-open > legacy > viseme_aa
 * among targets with a valid index. The MOUTH_OPEN_CAP applies to every
 * selected jaw target.
 */
export function applyGnmExpressionWeightsToAnnyFace(
  morphDict: Record<string, number> | undefined | null,
  influences: number[] | Float32Array | undefined | null,
  gnmWeights: Readonly<Record<string, number>> | null | undefined,
  options?: { enabled?: boolean | undefined; blend?: number | undefined },
): { appliedCount: number; nonZeroCount: number; maxWeight: number } {
  if (options?.enabled === false || !morphDict || !influences) {
    return { appliedCount: 0, nonZeroCount: 0, maxWeight: 0 };
  }
  const rawBlend = options?.blend;
  const blend = rawBlend === undefined || !Number.isFinite(rawBlend) ? 1 : clamp01(rawBlend);
  if (blend === 0) {
    return { appliedCount: 0, nonZeroCount: 0, maxWeight: 0 };
  }

  const weights = resolveAnnyMpfbWeightsFromGnm(gnmWeights);
  const jawTarget = (["mouth-open", LEGACY_MOUTH_OPEN_TARGET, "viseme_aa"] as const).find(
    (target) => Object.hasOwn(morphDict, target) && isValidMorphIndex(morphDict[target], influences.length),
  );

  const targetsToWrite: string[] = [];
  for (const target of ANNY_MPFB_FACE_MORPH_TARGETS) {
    if ((target === "mouth-open" || target === "viseme_aa") && target !== jawTarget) {
      continue;
    }
    targetsToWrite.push(target);
  }
  if (jawTarget === LEGACY_MOUTH_OPEN_TARGET) {
    targetsToWrite.push(LEGACY_MOUTH_OPEN_TARGET);
  }

  let appliedCount = 0;
  let nonZeroCount = 0;
  let maxWeight = 0;
  for (const target of targetsToWrite) {
    if (!Object.hasOwn(morphDict, target)) {
      continue;
    }
    const index = morphDict[target];
    if (!isValidMorphIndex(index, influences.length)) {
      continue;
    }
    const weight = weights[target] ?? 0;
    const current = influences[index];
    const base = typeof current === "number" && Number.isFinite(current) ? current : 0;
    let value = clamp01(base * (1 - blend) + weight * blend);
    const cappedJaw = target === jawTarget;
    if (cappedJaw) {
      value = Math.min(value, MOUTH_OPEN_CAP);
    }
    influences[index] = value;
    let stored = influences[index] ?? value;
    if (cappedJaw && influences instanceof Float32Array) {
      let guard = 0;
      while (stored > MOUTH_OPEN_CAP && guard < 4) {
        stored = stepDownFloat32(stored);
        influences[index] = stored;
        stored = influences[index] ?? stored;
        guard += 1;
      }
    }
    appliedCount += 1;
    if (stored > 0) {
      nonZeroCount += 1;
    }
    if (stored > maxWeight) {
      maxWeight = stored;
    }
  }
  return { appliedCount, nonZeroCount, maxWeight };
}
