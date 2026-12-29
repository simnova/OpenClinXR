/**
 * Opt-in compact GNM expression adapter for the WebXR runtime.
 *
 * WHY: GNM meshes expose OpenXR-style expression channels, but the shipped
 * Anny/MPFB2 runtime must stay the 100% default. This module is therefore
 * standalone and strictly opt-in: nothing here runs unless a caller passes
 * the flag (or the env var) and explicitly applies the resolved weights.
 * When disabled, `applyGnmExpressionWeightsToMorphDict` never mutates the
 * morph influences, so the default path is byte-for-byte untouched.
 *
 * The channel list is the ONE shared 16-target contract: the exact
 * snake_case compact clinical targets also exported as
 * `GNM_COMPACT_WEBXR_MORPH_TARGETS` in model-vetting's
 * `gnm-expression-map.ts` (16 symmetric targets: brow, lid/eye, cheek,
 * nose/upper-lip, mouth, jaw, chin). It explicitly excludes every
 * tongue-protrusion channel: driving a tongue-out shape against fitted
 * teeth clips through the teeth mesh, so there is no safe runtime weight
 * for it here. Dental (TH) speech likewise never routes to a tongue
 * channel in this adapter.
 *
 * Resolved jaw_drop is capped at the repo-wide MOUTH_OPEN_CAP for every
 * emotion/viseme/base combination (and a raw jaw_drop weight is capped again
 * when applied), an explicit rest viseme closes the jaw_drop to <= 0.05 for
 * every emotion, and the lip_press baseline is 0 (neutral GNM lips are
 * already in contact, so rest must not press them; only a bilabial viseme
 * seals the lips). Lip funnel and pucker are one merged canonical target
 * (`lip_funnel_pucker`, the max of the funnel/pucker baselines), matching
 * the compact folding in model-vetting. When a target's own key is absent
 * from a mesh's morph dictionary, application falls back to that target's
 * OpenXR aliases — camelCase L/R names (e.g. `jawOpen`, `browInnerUpL`)
 * and snake_case L/R names (e.g. `inner_brow_raiser_l`) — so both compact
 * snake_case GLB dictionaries and OpenXR camelCase dictionaries work;
 * channels landing on one index are collected first, keeping the max
 * clamped weight, and each index is blended and written exactly once from
 * its original influence.
 *
 * Current status: no shipped GLB carries these morph targets yet; the opt-in
 * bridge in this package (`gnm-expression-runtime-bridge.ts`) is the only
 * caller, and only when explicitly enabled.
 *
 * claimScope: opt-in morph-weight resolution/application only.
 * notEvidenceFor: clinical affect, validated expression quality, Quest.
 */

import {
  expressionWeightsForEmotion,
  type UiXrExpressionEmotion,
  type UiXrExpressionWeights,
} from "@xr-dialogue-lib/actor-turn-playback";
import { MOUTH_OPEN_CAP } from "@xr-dialogue-lib/viseme-core";

/**
 * Shared 16-target GNM runtime contract: the exact canonical snake_case
 * compact targets matching `GNM_COMPACT_WEBXR_MORPH_TARGETS` in
 * model-vetting's `gnm-expression-map.ts`. Resolved weights are keyed by
 * these names; OpenXR camelCase/L-R names exist only as dictionary
 * fallbacks (see GNM_CHANNEL_ALIASES below).
 */
export const GNM_EXPRESSION_CHANNELS = [
  "brow_inner_raise",
  "brow_outer_raise",
  "brow_lower",
  "upper_lid_raise",
  "lid_tighten",
  "eyes_close",
  "cheek_raise",
  "nose_wrinkle_upper_lip_raise",
  "lip_corner_pull",
  "lip_corner_depress",
  "lip_press",
  "lip_funnel_pucker",
  "jaw_drop",
  "lower_lip_depress",
  "lip_stretch",
  "chin_raise",
] as const;
export type GnmExpressionChannel = (typeof GNM_EXPRESSION_CHANNELS)[number];

const GNM_CHANNEL_SET = new Set<string>(GNM_EXPRESSION_CHANNELS);

/**
 * Fallback morph names per canonical target, used only when the target's
 * own key is absent from a mesh's dictionary. Covers both OpenXR
 * camelCase dictionaries (the pre-unification runtime keys, e.g.
 * `jawOpen`, `browInnerUpL`) and snake_case L/R OpenXR dictionaries (the
 * 68-channel authoring vocabulary in model-vetting), so either GLB
 * naming style works seamlessly. Package-internal (consumed by the bridge
 * in this package to recognise GNM-carrying meshes): the returned/resolved
 * weight keys stay exactly the canonical names above.
 */
export const GNM_CHANNEL_ALIASES: Record<GnmExpressionChannel, readonly string[]> = {
  brow_inner_raise: ["browInnerUpL", "browInnerUpR", "inner_brow_raiser_l", "inner_brow_raiser_r"],
  brow_outer_raise: ["browOuterUpL", "browOuterUpR", "outer_brow_raiser_l", "outer_brow_raiser_r"],
  brow_lower: ["browLowererL", "browLowererR", "brow_lowerer_l", "brow_lowerer_r"],
  upper_lid_raise: ["upperLidRaiserL", "upperLidRaiserR", "upper_lid_raiser_l", "upper_lid_raiser_r"],
  lid_tighten: ["eyeSquintL", "eyeSquintR", "lidTightenerL", "lidTightenerR", "lid_tightener_l", "lid_tightener_r"],
  eyes_close: ["eyesClosedL", "eyesClosedR", "eyeCloseL", "eyeCloseR", "eyes_closed_l", "eyes_closed_r"],
  cheek_raise: ["cheekSquintL", "cheekSquintR", "cheekRaiserL", "cheekRaiserR", "cheek_raiser_l", "cheek_raiser_r"],
  nose_wrinkle_upper_lip_raise: [
    "noseWrinklerL",
    "noseWrinklerR",
    "nose_wrinkler_l",
    "nose_wrinkler_r",
    "upperLipRaiserL",
    "upperLipRaiserR",
    "upper_lip_raiser_l",
    "upper_lip_raiser_r",
  ],
  lip_corner_pull: [
    "mouthSmileL",
    "mouthSmileR",
    "lipCornerPullerL",
    "lipCornerPullerR",
    "lip_corner_puller_l",
    "lip_corner_puller_r",
    "dimpler_l",
    "dimpler_r",
  ],
  lip_corner_depress: [
    "mouthFrownL",
    "mouthFrownR",
    "lipCornerDepressorL",
    "lipCornerDepressorR",
    "lip_corner_depressor_l",
    "lip_corner_depressor_r",
  ],
  lip_press: ["mouthClose", "lipPressorL", "lipPressorR", "lip_pressor_l", "lip_pressor_r", "lip_tightener_l", "lip_tightener_r"],
  lip_funnel_pucker: [
    "mouthFunnel",
    "mouthPucker",
    "lipFunnelerLb",
    "lipFunnelerLt",
    "lipFunnelerRb",
    "lipFunnelerRt",
    "lipPuckerL",
    "lipPuckerR",
    "lip_funneler_lb",
    "lip_funneler_lt",
    "lip_funneler_rb",
    "lip_funneler_rt",
    "lip_pucker_l",
    "lip_pucker_r",
  ],
  jaw_drop: ["jawOpen"],
  lower_lip_depress: ["lowerLipDepressorL", "lowerLipDepressorR", "lower_lip_depressor_l", "lower_lip_depressor_r"],
  lip_stretch: ["lipStretcherL", "lipStretcherR", "lip_stretcher_l", "lip_stretcher_r"],
  chin_raise: ["chinRaiserB", "chinRaiserT", "chin_raiser_b", "chin_raiser_t"],
};

/** Env var that opts in when its value is exactly "1". */
export const GNM_EXPRESSION_MODE_ENV_VAR = "OPENCLINXR_GNM_EXPRESSIONS" as const;

/** Rest/neutral jaw ceiling: a resting neutral face must not gape. */
export const GNM_NEUTRAL_JAW_OPEN_CAP = 0.05;
/** Closed bilabial (PP/B/M) jaw ceiling: lips seal only with the jaw shut. */
export const GNM_BILABIAL_JAW_OPEN_CAP = 0.04;

export type GnmExpressionModeOptions = {
  gnmExpressionMode?: boolean;
  env?: Record<string, string | undefined>;
};

export type GnmVisemeInput = {
  shape?: string;
  weight?: number;
};

export type GnmApplyOptions = GnmExpressionModeOptions & {
  /** 0..1 blend toward the GNM weight; defaults to 1 (direct write). */
  blend?: number;
  /**
   * Jaw ceiling for a raw `jaw_drop` weight landing on a mesh. Defaults to
   * (and any invalid value falls back to) MOUTH_OPEN_CAP. The bridge's
   * deterministic `speaking` cue is the one caller that passes Infinity:
   * jaw_drop = 1.0 there is a geometry-review pose for the inspection head,
   * never a live speech weight.
   */
  jawDropCap?: number | undefined;
};

export type GnmExpressionApplyResult = {
  appliedCount: number;
  skippedKeys: string[];
  mode: "gnm" | "disabled";
};

/**
 * Strictly opt-in gate. Defaults to false; enabled only by an explicit
 * `gnmExpressionMode === true` or `OPENCLINXR_GNM_EXPRESSIONS === "1"` in
 * the injected env. The global environment is never read implicitly.
 */
export function isGnmExpressionModeEnabled(options?: GnmExpressionModeOptions): boolean {
  if (options?.gnmExpressionMode === true) {
    return true;
  }
  return options?.env?.[GNM_EXPRESSION_MODE_ENV_VAR] === "1";
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.min(1, Math.max(0, value));
}

function sanitizeBaseField(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? clamp01(value) : clamp01(fallback);
}

/**
 * Emotion preset lifts the caller-supplied base weights halfway toward the
 * known-good per-emotion weights, but never lowers a stronger base signal.
 * On the normal path (base === preset from `expressionWeightsForEmotion`)
 * the caller values pass through unchanged.
 */
function effectiveWeights(
  emotion: UiXrExpressionEmotion,
  baseWeights: UiXrExpressionWeights,
): UiXrExpressionWeights {
  const preset = expressionWeightsForEmotion(
    // Runtime callers outside the union degrade to neutral/rest.
    (["neutral", "anxious", "concerned", "reassured", "pain"] as const).includes(emotion)
      ? emotion
      : "neutral",
  );
  const lift = (base: number | undefined, presetValue: number): number => {
    const clean = sanitizeBaseField(base, presetValue);
    return clamp01(clean + 0.5 * Math.max(0, presetValue - clean));
  };
  return {
    mouthOpen: lift(baseWeights?.mouthOpen, preset.mouthOpen),
    browConcern: lift(baseWeights?.browConcern, preset.browConcern),
    cheekTension: lift(baseWeights?.cheekTension, preset.cheekTension),
  };
}

type VisemeCategory = "rest" | "bilabial" | "open" | "wide" | "rounded" | "teeth" | "dental" | "mid" | "unknown";

const REST_SHAPES = new Set(["", "SIL", "SILENCE", "REST", "NEUTRAL", "NONE"]);
const BILABIAL_SHAPES = new Set([
  "PP",
  "P",
  "B",
  "M",
  "MBP",
  "BMP",
  "MP",
  "BP",
  "BILABIAL",
  "CLOSED",
  "SEALED",
]);
const OPEN_SHAPES = new Set(["AA", "A", "AH", "OH", "OPEN", "AW"]);
const WIDE_SHAPES = new Set(["E", "EE", "EH", "I", "II", "IH", "IY", "EY", "WIDE", "SPREAD", "SMILE"]);
const ROUNDED_SHAPES = new Set(["OU", "O", "U", "UU", "UW", "UH", "W", "WH", "ROUNDED", "ROUND"]);
const TEETH_SHAPES = new Set([
  "FF",
  "F",
  "V",
  "FV",
  "SS",
  "S",
  "Z",
  "ZH",
  "SH",
  "CH",
  "TEETH",
  "LABIODENTAL",
]);
const DENTAL_SHAPES = new Set(["TH", "DH", "DENTAL"]);
const MID_SHAPES = new Set(["L", "LL", "R", "RR", "MID", "MIDDLE", "T", "D", "N", "K", "G", "NG", "KK", "GG"]);

function categorizeViseme(shape: string | undefined): VisemeCategory {
  const normalized = (shape ?? "")
    .trim()
    .toUpperCase()
    .replace(/^VISEME_/, "")
    .replace(/[\s-]+/gu, "_");
  if (REST_SHAPES.has(normalized)) return "rest";
  if (BILABIAL_SHAPES.has(normalized)) return "bilabial";
  if (OPEN_SHAPES.has(normalized)) return "open";
  if (WIDE_SHAPES.has(normalized)) return "wide";
  if (ROUNDED_SHAPES.has(normalized)) return "rounded";
  if (TEETH_SHAPES.has(normalized)) return "teeth";
  if (DENTAL_SHAPES.has(normalized)) return "dental";
  if (MID_SHAPES.has(normalized)) return "mid";
  // Descriptive spellings ("bilabial_close", "round_lips", ...) fall back to keywords.
  if (normalized.includes("BILABIAL") || normalized.includes("CLOSED") || normalized.includes("SEAL")) {
    return "bilabial";
  }
  if (normalized.includes("ROUND")) return "rounded";
  if (normalized.includes("OPEN")) return "open";
  if (normalized.includes("WIDE") || normalized.includes("SPREAD")) return "wide";
  if (normalized.includes("LABIODENTAL") || normalized.includes("TEETH")) return "teeth";
  if (normalized.includes("DENTAL")) return "dental";
  if (normalized.includes("REST") || normalized.includes("SILENCE")) return "rest";
  return "unknown";
}

type VisemeMouthTarget = {
  jawOpen: number;
  mouthClose: number;
  mouthFunnel: number;
  mouthPucker: number;
  mouthSmile: number;
  lowerLipDepress: number;
  lipStretch: number;
};

/** Per-category mouth targets the baseline blends toward by viseme weight. */
const VISEME_MOUTH_TARGETS: Partial<Record<VisemeCategory, VisemeMouthTarget>> = {
  // Bilabial/sealed: jaw shut (hard-capped again below), lips pressed shut.
  bilabial: { jawOpen: 0.02, mouthClose: 0.92, mouthFunnel: 0.04, mouthPucker: 0.1, mouthSmile: 0.06, lowerLipDepress: 0.02, lipStretch: 0.05 },
  // Jaw targets follow the repo openness ordering scaled so open = MOUTH_OPEN_CAP:
  // teeth < rounded < wide < mid < open.
  open: { jawOpen: MOUTH_OPEN_CAP, mouthClose: 0.05, mouthFunnel: 0.08, mouthPucker: 0.04, mouthSmile: 0.05, lowerLipDepress: 0.55, lipStretch: 0.2 },
  wide: { jawOpen: 0.18, mouthClose: 0.18, mouthFunnel: 0.06, mouthPucker: 0.03, mouthSmile: 0.38, lowerLipDepress: 0.18, lipStretch: 0.8 },
  rounded: { jawOpen: 0.13, mouthClose: 0.1, mouthFunnel: 0.72, mouthPucker: 0.38, mouthSmile: 0.04, lowerLipDepress: 0.08, lipStretch: 0.06 },
  teeth: { jawOpen: 0.08, mouthClose: 0.22, mouthFunnel: 0.05, mouthPucker: 0.08, mouthSmile: 0.12, lowerLipDepress: 0.12, lipStretch: 0.55 },
  // Dental TH is produced without any tongue channel here (teeth clipping).
  dental: { jawOpen: 0.1, mouthClose: 0.2, mouthFunnel: 0.1, mouthPucker: 0.06, mouthSmile: 0.08, lowerLipDepress: 0.15, lipStretch: 0.1 },
  mid: { jawOpen: 0.2, mouthClose: 0.25, mouthFunnel: 0.18, mouthPucker: 0.18, mouthSmile: 0.1, lowerLipDepress: 0.3, lipStretch: 0.25 },
};

/**
 * Resolve clamped [0,1] compact GNM morph weights from a clinical emotion,
 * its base UI-XR weights, and an optional speech viseme.
 *
 * Guards, applied last: jaw_drop <= MOUTH_OPEN_CAP for every combination,
 * jaw_drop <= 0.05 for an explicit rest viseme or a neutral rest face,
 * closed bilabial jaw_drop <= 0.04, lip_press baseline 0 (only a bilabial
 * viseme presses the lips), and no tongue-protrusion key can ever appear
 * (the output is built only from GNM_EXPRESSION_CHANNELS).
 *
 * All 16 canonical targets are driven: the upper-face targets
 * (brow_outer_raise, upper_lid_raise, eyes_close,
 * nose_wrinkle_upper_lip_raise, chin_raise) from the emotion/base
 * brow+cheek signals, and the mouth-adjacent targets (lower_lip_depress,
 * lip_stretch) additionally from viseme targets analogous to the jaw.
 */
export function resolveGnmRuntimeExpressionWeights(
  emotion: UiXrExpressionEmotion,
  baseWeights: UiXrExpressionWeights,
  viseme?: GnmVisemeInput,
): Record<string, number> {
  const effective = effectiveWeights(emotion, baseWeights);
  const brow = effective.browConcern;
  const cheek = effective.cheekTension;
  const mouth = effective.mouthOpen;

  let jawOpen = clamp01(mouth * 0.55);
  // Baseline 0: neutral GNM lips are already in contact, so rest must not
  // press them. Only a lip-seal (bilabial) viseme target raises lip_press.
  let mouthClose = 0;
  let mouthFunnel = clamp01(0.05 + 0.25 * mouth + 0.1 * cheek);
  let mouthPucker = clamp01(0.03 + 0.15 * cheek + 0.1 * mouth);

  const smilePreset = emotion === "reassured" ? 0.38 : emotion === "neutral" ? 0.1 : 0.04;
  let mouthSmile = clamp01(smilePreset * (1 - 0.45 * brow));
  const frownScale = emotion === "reassured" ? 0.35 : 1;
  const mouthFrown = clamp01((0.04 + 0.45 * brow + 0.25 * cheek) * frownScale);

  const browInnerUp = clamp01(0.1 + 0.5 * brow);
  const browLowerer = clamp01(0.04 + 0.72 * brow);
  const cheekSquint = clamp01(0.05 + 0.55 * cheek + 0.15 * brow);
  const eyeSquint = clamp01(0.02 + 0.3 * brow + 0.35 * cheek);
  // Upper-face targets folded into the shared contract (emotion/base driven):
  // outer brow tracks brow concern damped by cheek tension; upper lid raise
  // is antagonistic to lid tightening; eye closure and the AU9/10 nose
  // wrinkle / upper-lip raise peak at pain (brow x cheek interaction, so
  // worry-anxious stays well below pain); chin raise (mentalis) tracks
  // brow+cheek distress.
  const browOuterRaise = clamp01(0.02 + 0.25 * brow * (1 - 0.5 * cheek));
  const upperLidRaise = clamp01(0.06 + 0.3 * brow - 0.35 * cheek);
  const eyesClose = clamp01(0.02 + 0.45 * cheek + 0.15 * brow);
  const noseWrinkleUpperLipRaise = clamp01(0.02 + 0.9 * cheek * brow + 0.05 * cheek);
  const chinRaise = clamp01(0.02 + 0.22 * brow + 0.15 * cheek);
  // Mouth-adjacent targets: lower-lip depression follows jaw opening;
  // lip stretch follows the smile, both viseme-blended below.
  let lowerLipDepress = clamp01(0.03 + 0.5 * mouth + 0.1 * cheek);
  let lipStretch = clamp01(0.02 + 0.6 * mouthSmile + 0.05 * mouth);

  const category = categorizeViseme(viseme?.shape);
  const rawWeight = viseme?.weight;
  const visemeWeight =
    category === "rest" || category === "unknown"
      ? 0
      : rawWeight === undefined
        ? 1
        : clamp01(typeof rawWeight === "number" ? rawWeight : 0);
  const targets = VISEME_MOUTH_TARGETS[category];
  if (targets && visemeWeight > 0) {
    const blendTo = (baseline: number, target: number): number =>
      clamp01(baseline * (1 - visemeWeight) + target * visemeWeight);
    jawOpen = blendTo(jawOpen, targets.jawOpen);
    mouthClose = blendTo(mouthClose, targets.mouthClose);
    mouthFunnel = blendTo(mouthFunnel, targets.mouthFunnel);
    mouthPucker = blendTo(mouthPucker, targets.mouthPucker);
    mouthSmile = blendTo(mouthSmile, targets.mouthSmile);
    lowerLipDepress = blendTo(lowerLipDepress, targets.lowerLipDepress);
    lipStretch = blendTo(lipStretch, targets.lipStretch);
  }

  // Anatomical safety guards (override every baseline/target above).
  jawOpen = Math.min(jawOpen, MOUTH_OPEN_CAP);
  // An explicitly supplied rest shape (sil/silence/rest/...) closes the jaw
  // for every emotion. No viseme, or an undefined/empty shape, keeps the
  // emotion's own jaw opening (neutral rest still caps below).
  const explicitRestViseme =
    category === "rest" && typeof viseme?.shape === "string" && viseme.shape.trim() !== "";
  if (category === "bilabial") {
    jawOpen = Math.min(jawOpen, GNM_BILABIAL_JAW_OPEN_CAP);
  } else if (explicitRestViseme) {
    jawOpen = Math.min(jawOpen, GNM_NEUTRAL_JAW_OPEN_CAP);
  } else if (emotion === "neutral" && visemeWeight === 0) {
    jawOpen = Math.min(jawOpen, GNM_NEUTRAL_JAW_OPEN_CAP);
  }

  // Funnel and pucker fold into the single merged canonical target,
  // keeping the max — the same resolution the alias fallback used when
  // both landed on `lip_funnel_pucker`.
  const lipFunnelPucker = Math.max(mouthFunnel, mouthPucker);
  return {
    brow_inner_raise: browInnerUp,
    brow_outer_raise: browOuterRaise,
    brow_lower: browLowerer,
    upper_lid_raise: upperLidRaise,
    lid_tighten: eyeSquint,
    eyes_close: eyesClose,
    cheek_raise: cheekSquint,
    nose_wrinkle_upper_lip_raise: noseWrinkleUpperLipRaise,
    lip_corner_pull: clamp01(mouthSmile),
    lip_corner_depress: clamp01(mouthFrown),
    lip_press: clamp01(mouthClose),
    lip_funnel_pucker: clamp01(lipFunnelPucker),
    jaw_drop: clamp01(jawOpen),
    lower_lip_depress: clamp01(lowerLipDepress),
    lip_stretch: clamp01(lipStretch),
    chin_raise: chinRaise,
  };
}

/**
 * Write GNM weights into a three.js-style morph dict/influences pair.
 *
 * Disabled (default): influences are never mutated and every requested key
 * is reported skipped. Enabled: a canonical GNM target is written to its
 * own dictionary key when present; when that key is absent, it is written
 * to every OpenXR alias for the target present in the dictionary
 * (camelCase L/R and snake_case L/R, see GNM_CHANNEL_ALIASES), so compact
 * snake_case and OpenXR camelCase GLB dictionaries both work. Weight keys
 * are the canonical names; legacy camelCase keys are not accepted as
 * weight keys. A raw jaw_drop weight is capped at MOUTH_OPEN_CAP
 * whichever jaw morph it lands on. Several targets can land on one index
 * (aliases present on a shared index): per-index clamped weights are
 * collected first keeping the max, then each index is blended (by
 * `blend`, default 1) and written exactly once from its original
 * influence. `appliedCount` counts requested targets reaching at least
 * one valid index; the rest are skipped.
 * Tongue keys and non-GNM keys are always skipped, and the same
 * in-bounds-integer-index and finite-weight checks apply to aliases.
 */
export function applyGnmExpressionWeightsToMorphDict(
  morphTargetDictionary: Record<string, number>,
  morphTargetInfluences: number[],
  weights: Record<string, number>,
  options?: GnmApplyOptions,
): GnmExpressionApplyResult {
  const requestedKeys = weights && typeof weights === "object" ? Object.keys(weights) : [];
  if (!isGnmExpressionModeEnabled(options)) {
    return { appliedCount: 0, skippedKeys: [...requestedKeys], mode: "disabled" };
  }
  const skippedKeys: string[] = [];
  if (!morphTargetDictionary || !Array.isArray(morphTargetInfluences) || morphTargetInfluences.length === 0) {
    return { appliedCount: 0, skippedKeys: [...requestedKeys], mode: "gnm" };
  }
  const blend =
    options?.blend === undefined || !Number.isFinite(options.blend) ? 1 : clamp01(options.blend);
  const jawCap =
    typeof options?.jawDropCap === "number" && (Number.isFinite(options.jawDropCap) ? options.jawDropCap >= 0 : options.jawDropCap === Infinity)
      ? options.jawDropCap
      : MOUTH_OPEN_CAP;
  let appliedCount = 0;
  const perIndexMax = new Map<number, number>();
  for (const key of requestedKeys) {
    // Tongue-protrusion channels are excluded even if a mesh carries them.
    if (!GNM_CHANNEL_SET.has(key) || key.toLowerCase().includes("tongue")) {
      skippedKeys.push(key);
      continue;
    }
    const numeric = Number(weights[key]);
    if (!Number.isFinite(numeric)) {
      skippedKeys.push(key);
      continue;
    }
    const clampedRaw = clamp01(numeric);
    // A caller can pass raw weights, so cap the jaw weight itself here too.
    const clamped = key === "jaw_drop" ? Math.min(clampedRaw, jawCap) : clampedRaw;
    const targetNames = Object.hasOwn(morphTargetDictionary, key)
      ? [key]
      : GNM_CHANNEL_ALIASES[key as GnmExpressionChannel];
    let reachedValidIndex = false;
    for (const targetName of targetNames) {
      if (!Object.hasOwn(morphTargetDictionary, targetName)) {
        continue;
      }
      const index = morphTargetDictionary[targetName];
      if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index >= morphTargetInfluences.length) {
        continue;
      }
      reachedValidIndex = true;
      const previous = perIndexMax.get(index);
      if (previous === undefined || clamped > previous) {
        perIndexMax.set(index, clamped);
      }
    }
    if (!reachedValidIndex) {
      skippedKeys.push(key);
      continue;
    }
    appliedCount += 1;
  }
  for (const [index, clamped] of perIndexMax) {
    const current = Number(morphTargetInfluences[index]);
    const base = Number.isFinite(current) ? current : 0;
    morphTargetInfluences[index] = clamp01(base * (1 - blend) + clamped * blend);
  }
  return { appliedCount, skippedKeys, mode: "gnm" };
}
