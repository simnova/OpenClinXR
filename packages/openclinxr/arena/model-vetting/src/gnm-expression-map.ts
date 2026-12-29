/**
 * Authored mapping from repo emotions/visemes to GNM semantic-label blend
 * coefficients and to OpenXR (`XR_ANDROID_face_tracking`) channels.
 *
 * Weights in this module are AUTHORED values, not measured fits. No GNM
 * decoder, PCA fit, mesh capture, or human rating produced these numbers;
 * they are hand-authored blend coefficients chosen to preserve the repo's
 * existing openness ordering, emotion distinctions, and lip-seal behaviour
 * when expressed in GNM/OpenXR vocabulary.
 *
 * The one measured thing here is `GNM_LIP_GAP_MM` below: the per-label
 * lip-gap table measured against the real GNM decoder (model GNM Head V4
 * at commit 69a73d4; each label is the mean of 64 decoder samples at
 * weight 1.0, gap = inner-lip delta in mm relative to neutral at the
 * midline). Authored weights are sized against that table so sealed
 * frames stay sealed, viseme/emotion openings land in their measured
 * bounds, and combined blends respect the 16 mm opening cap. Neutral
 * GNM lips are already in contact (0.66 mm of overlap), so a sealed
 * frame is the zero blend: labels are suppressed, never added, to seal.
 *
 * How a GNM semantic label becomes geometry (context, not computed here):
 * GNM's `semantic_sampler.py` one-hot encodes a label, feeds it with a latent
 * sample to a CVAE decoder, and the decoder output is a 383-dimensional PCA
 * expression for the HEAD model. Labels are therefore one-hot SAMPLES from a
 * decoder (whole-expression samples), so a "weight" on a label is a blend
 * coefficient that THIS module defines, not a GNM-native parameter. GNM does
 * not expose a per-label scalar dial with these semantics, a brow-only dial,
 * a jaw-only dial, a lip-seal-with-jaw-closed dial, or a labiodental (f/v)
 * dial. Where an intended shape needs one of those, coverage reports
 * `requires_regional_pca_fit` instead of pretending a whole-face label is a
 * regional control. The GNM HEAD PCA regions named in coverage are
 * left_eye_region (100), right_eye_region (100), lower_face_region (150),
 * tongue (1 mean + 31 PCA coefficients), and pupils (1), totalling 383.
 *
 * Repo anchors this mapping preserves:
 * - Viseme openness ordering from `visemeOpenness` in
 *   `packages/openclinxr/xr-humanoid-animation-lib/face-rig/src/face-rig.ts` and
 *   `VISEME_OPENNESS` in `./viseme-timeline.ts`: rest 0, closed .08,
 *   teeth .2, rounded .34, wide .46, mid .52, open .78 (aliases share the
 *   canonical value: sil 0, PP .08, SS/FV .2, OU .34, E/IH .46, L .52,
 *   AA/OH .78).
 * - Lip seal for closed frames from `./lip-seal-drive`-style behaviour in
 *   `packages/openclinxr/xr-humanoid-animation-lib/face-rig/src/lip-seal-drive.ts`: sealed
 *   tokens are pp/sil/silence/rest/closed.
 * - Jaw cap: `MOUTH_OPEN_CAP = 0.3` at
 *   `packages/openclinxr/xr-dialogue-lib/viseme-core/src/viseme-morph-apply.ts:75`
 *   (re-exported from `packages/openclinxr/xr-dialogue/src/package-viseme.ts`).
 *   The jaw_drop cap here is exactly that value and no higher.
 *
 * claimScope: authored_gnm_expression_mapping. notEvidenceFor: validated
 * affect recognition, clinical scoring, production facial animation quality.
 */

export const GNM_EXPRESSION_CLAIM_SCOPE = "authored_gnm_expression_mapping" as const;

export const GNM_EXPRESSION_NOT_EVIDENCE_FOR = [
  "validated affect recognition",
  "clinical scoring",
  "production facial animation quality",
] as const;

export const GNM_SEMANTIC_LABELS = [
  "surprise",
  "disgust",
  "suck",
  "compress_face",
  "stretch_face",
  "happy",
  "squint",
  "platysma",
  "blow",
  "funneler",
  "smile_wide",
  "corners_down",
  "pucker",
  "wink_left",
  "wink_right",
  "mouth_left",
  "mouth_right",
  "lips_roll_in",
  "snarl",
  "tongue_center",
] as const;
export type GnmSemanticLabel = (typeof GNM_SEMANTIC_LABELS)[number];

export const OPENXR_CHANNELS = [
  "brow_lowerer_l",
  "brow_lowerer_r",
  "cheek_puff_l",
  "cheek_puff_r",
  "cheek_raiser_l",
  "cheek_raiser_r",
  "cheek_suck_l",
  "cheek_suck_r",
  "chin_raiser_b",
  "chin_raiser_t",
  "dimpler_l",
  "dimpler_r",
  "eyes_closed_l",
  "eyes_closed_r",
  "eyes_look_down_l",
  "eyes_look_down_r",
  "eyes_look_left_l",
  "eyes_look_left_r",
  "eyes_look_right_l",
  "eyes_look_right_r",
  "eyes_look_up_l",
  "eyes_look_up_r",
  "inner_brow_raiser_l",
  "inner_brow_raiser_r",
  "jaw_drop",
  "jaw_sideways_left",
  "jaw_sideways_right",
  "jaw_thrust",
  "lid_tightener_l",
  "lid_tightener_r",
  "lip_corner_depressor_l",
  "lip_corner_depressor_r",
  "lip_corner_puller_l",
  "lip_corner_puller_r",
  "lip_funneler_lb",
  "lip_funneler_lt",
  "lip_funneler_rb",
  "lip_funneler_rt",
  "lip_pressor_l",
  "lip_pressor_r",
  "lip_pucker_l",
  "lip_pucker_r",
  "lip_stretcher_l",
  "lip_stretcher_r",
  "lip_suck_lb",
  "lip_suck_lt",
  "lip_suck_rb",
  "lip_suck_rt",
  "lip_tightener_l",
  "lip_tightener_r",
  "lips_toward",
  "lower_lip_depressor_l",
  "lower_lip_depressor_r",
  "mouth_left",
  "mouth_right",
  "nose_wrinkler_l",
  "nose_wrinkler_r",
  "outer_brow_raiser_l",
  "outer_brow_raiser_r",
  "upper_lid_raiser_l",
  "upper_lid_raiser_r",
  "upper_lip_raiser_l",
  "upper_lip_raiser_r",
  "tongue_out",
  "tongue_left",
  "tongue_right",
  "tongue_up",
  "tongue_down",
] as const;
export type OpenXrChannel = (typeof OPENXR_CHANNELS)[number];

export const GNM_HEAD_PCA_REGION_DIMS = {
  left_eye_region: 100,
  right_eye_region: 100,
  lower_face_region: 150,
  tongue_mean: 1,
  tongue_pca: 31,
  pupils: 1,
  total: 383,
} as const;
export type GnmHeadPcaRegionDims = typeof GNM_HEAD_PCA_REGION_DIMS;

/**
 * Repo jaw cap, quoted verbatim: `MOUTH_OPEN_CAP = 0.3` in
 * `packages/openclinxr/xr-dialogue-lib/viseme-core/src/viseme-morph-apply.ts:75`.
 * jaw_drop in every output of this module is capped at this value, so this
 * one constant serves as both the mouth-open cap and the jaw_drop cap (there
 * is no separate jaw-drop cap value).
 */
export const GNM_MOUTH_OPEN_CAP = 0.3 as const;
/** Absolute tongue_out ceiling, reached only at the full jaw_drop cap. */
export const GNM_TONGUE_OUT_CAP = 0.6 as const;
/** tongue_out may not exceed jaw_drop * this factor (0 when the jaw is shut). */
export const GNM_TONGUE_OUT_PER_JAW_DROP = 2 as const;
/**
 * Semantic safety cap for the GNM `tongue_center` label, applied to every
 * unsealed output after combining (see `applyGnmAnatomicalCaps`).
 *
 * Measured on the GNM decoder: `tongue_center` is a tongue-OUT label, not a
 * jaw opener. Tongue front relative to the lower teeth is -5.9 mm at neutral
 * and +17.3 mm at `tongue_center` weight 1.0 (roughly linear, crossing 0 near
 * weight 0.25), so a weight of 0.2 still keeps the tongue behind the lower
 * teeth (est. about -1.3 mm before other labels contribute). Jaw opening
 * instead comes from `stretch_face`/`surprise`, which lower the jaw while the
 * tongue stays behind the teeth. On sealed frames `tongue_center` stays 0.
 */
export const GNM_TONGUE_CENTER_CAP = 0.2 as const;

/**
 * MEASURED per-label lip gap (mm delta from neutral at the midline inner
 * lips, label = mean of 64 decoder samples at weight 1.0), measured on
 * model GNM Head V4 at commit 69a73d4. These are measured values, unlike
 * the authored blend weights above/below. Neutral lips already overlap
 * by 0.66 mm, so a delta above ~0.66 mm is a visible opening.
 */
export const GNM_LIP_GAP_MM: Readonly<Record<GnmSemanticLabel, number>> = {
  surprise: 10.25,
  disgust: 2.81,
  suck: 1.54,
  compress_face: 0.83,
  stretch_face: 28.82,
  happy: 9.05,
  squint: 1.14,
  platysma: 3.91,
  blow: 1.44,
  funneler: 15.12,
  smile_wide: 10.9,
  corners_down: 1.18,
  pucker: 7.2,
  wink_left: 0.92,
  wink_right: 1.21,
  mouth_left: 1.3,
  mouth_right: 1.41,
  lips_roll_in: 10.55,
  snarl: 10.1,
  tongue_center: 15.06,
};

/** Maximum estimated lip opening (mm) for any combined speech+emotion blend. */
export const GNM_MAX_OPENING_CAP_MM = 16 as const;
/** Estimated-gap budget (mm) a sealed (closed/rest) frame must fit within. */
export const GNM_SEALED_LIP_GAP_BUDGET_MM = 0.4 as const;
/** Moderate cap for lip_corner_puller/dimpler on sealed frames (closed-lip smile). */
export const GNM_SEALED_SMILE_CAP = 0.5 as const;
/** `reassured` is a mild smile (repo cheekTension .18), not full-strength happy. */
export const GNM_REASSURED_ALIAS_SCALE = 0.3 as const;

/** Pure estimate: weighted sum of measured per-label lip gaps (mm). */
export function estimateGnmLipGapMm(weights: GnmSemanticWeights): number {
  let total = 0;
  for (const label of GNM_SEMANTIC_LABELS) {
    const weight = weights[label];
    if (weight === undefined) continue;
    total += clamp01(weight) * GNM_LIP_GAP_MM[label];
  }
  return total;
}

export const CANONICAL_EMOTIONS = [
  "neutral",
  "anxious",
  "distressed",
  "angry",
  "happy",
  "surprised",
  "pain",
] as const;
export type GnmCanonicalEmotion = (typeof CANONICAL_EMOTIONS)[number];

export const CANONICAL_VISEMES = ["rest", "closed", "teeth", "rounded", "wide", "mid", "open"] as const;
export type GnmCanonicalViseme = (typeof CANONICAL_VISEMES)[number];

export type GnmVisemeToken =
  | GnmCanonicalViseme
  | "sil"
  | "PP"
  | "SS"
  | "FV"
  | "OU"
  | "E"
  | "IH"
  | "L"
  | "AA"
  | "OH";

export const VISEME_TOKENS: readonly GnmVisemeToken[] = [
  "rest",
  "sil",
  "closed",
  "PP",
  "teeth",
  "SS",
  "FV",
  "rounded",
  "OU",
  "wide",
  "E",
  "IH",
  "mid",
  "L",
  "open",
  "AA",
  "OH",
];

/** Repo openness per token (face-rig.ts / viseme-timeline.ts values above). */
export const GNM_VISEME_OPENNESS: Readonly<Record<GnmVisemeToken, number>> = {
  rest: 0,
  sil: 0,
  closed: 0.08,
  PP: 0.08,
  teeth: 0.2,
  SS: 0.2,
  FV: 0.2,
  rounded: 0.34,
  OU: 0.34,
  wide: 0.46,
  E: 0.46,
  IH: 0.46,
  mid: 0.52,
  L: 0.52,
  open: 0.78,
  AA: 0.78,
  OH: 0.78,
};

/**
 * OpenXR channels that part the lips (or move the jaw/tongue through the lip
 * opening). A sealed frame zeroes every one of these. `lips_toward`,
 * `lip_pressor_*`, `lip_tightener_*`, `lip_suck_*`, `chin_raiser_*`,
 * `lip_corner_depressor_*`, `lip_corner_puller_*`, and `dimpler_*` are
 * deliberately excluded: they are compatible with lips held shut (a
 * closed-lip smile via corner puller/dimpler is valid on sealed frames,
 * capped at `GNM_SEALED_SMILE_CAP`).
 */
export const GNM_LIP_PARTING_OPENXR_CHANNELS: readonly OpenXrChannel[] = [
  "jaw_drop",
  "jaw_sideways_left",
  "jaw_sideways_right",
  "jaw_thrust",
  "lip_funneler_lb",
  "lip_funneler_lt",
  "lip_funneler_rb",
  "lip_funneler_rt",
  "lip_pucker_l",
  "lip_pucker_r",
  "lip_stretcher_l",
  "lip_stretcher_r",
  "lower_lip_depressor_l",
  "lower_lip_depressor_r",
  "upper_lip_raiser_l",
  "upper_lip_raiser_r",
  "mouth_left",
  "mouth_right",
  "tongue_out",
  "tongue_left",
  "tongue_right",
  "tongue_up",
  "tongue_down",
];

/**
 * GNM labels that materially part the lips by measured gap (>= 2.5 mm at
 * weight 1.0; see `GNM_LIP_GAP_MM`). The opening cap scales only these
 * labels down. A sealed frame additionally suppresses every other
 * lip-moving label except upper-face `squint`/`compress_face`, scaled to
 * the sealed budget: neutral is already sealed, so sealing removes
 * labels rather than adding them (e.g. `lips_roll_in` measures +10.55 mm
 * and must never be used to seal).
 */
export const GNM_LIP_PARTING_SEMANTIC_LABELS: readonly GnmSemanticLabel[] = [
  "surprise",
  "disgust",
  "stretch_face",
  "happy",
  "platysma",
  "funneler",
  "smile_wide",
  "pucker",
  "lips_roll_in",
  "snarl",
  "tongue_center",
];

export type GnmSemanticWeights = Readonly<Partial<Record<GnmSemanticLabel, number>>>;
export type OpenXrWeights = Readonly<Partial<Record<OpenXrChannel, number>>>;

export type GnmCoverageStatus = "clean" | "composite" | "requires_regional_pca_fit";

export type GnmEmotionExpression = {
  requestedEmotion: string;
  canonicalEmotion: GnmCanonicalEmotion;
  usedFallback: boolean;
  intensity: number;
  /** Alias strength scale applied on top of intensity (1 except `reassured`). */
  aliasScale: number;
  /** Effective scale actually applied: clamp01(intensity) * aliasScale. */
  appliedScale: number;
  gnmWeights: GnmSemanticWeights;
  openxrWeights: OpenXrWeights;
  claimScope: typeof GNM_EXPRESSION_CLAIM_SCOPE;
  notEvidenceFor: readonly string[];
};

export type GnmVisemeExpression = {
  requestedViseme: string;
  visemeToken: GnmVisemeToken;
  canonicalViseme: GnmCanonicalViseme;
  usedFallback: boolean;
  openness: number;
  sealed: boolean;
  gnmWeights: GnmSemanticWeights;
  openxrWeights: OpenXrWeights;
  claimScope: typeof GNM_EXPRESSION_CLAIM_SCOPE;
  notEvidenceFor: readonly string[];
};

export type GnmSpeechEmotionInput = {
  emotion: string;
  intensity?: number;
  viseme: string;
};

export type GnmSpeechEmotionExpression = {
  requestedEmotion: string;
  canonicalEmotion: GnmCanonicalEmotion;
  usedEmotionFallback: boolean;
  requestedViseme: string;
  visemeToken: GnmVisemeToken;
  canonicalViseme: GnmCanonicalViseme;
  usedVisemeFallback: boolean;
  sealed: boolean;
  intensity: number;
  aliasScale: number;
  appliedScale: number;
  openness: number;
  gnmWeights: GnmSemanticWeights;
  openxrWeights: OpenXrWeights;
  claimScope: typeof GNM_EXPRESSION_CLAIM_SCOPE;
  notEvidenceFor: readonly string[];
};

export type GnmEmotionStateInput = {
  emotion: string;
  intensity?: number;
};

export type GnmEmotionInterpolationInput = {
  from: GnmEmotionStateInput;
  to: GnmEmotionStateInput;
  progress: number;
};

export type GnmEmotionInterpolation = {
  fromRequestedEmotion: string;
  toRequestedEmotion: string;
  fromCanonicalEmotion: GnmCanonicalEmotion;
  toCanonicalEmotion: GnmCanonicalEmotion;
  fromUsedFallback: boolean;
  toUsedFallback: boolean;
  usedFallback: boolean;
  fromIntensity: number;
  toIntensity: number;
  progress: number;
  gnmWeights: GnmSemanticWeights;
  openxrWeights: OpenXrWeights;
  claimScope: typeof GNM_EXPRESSION_CLAIM_SCOPE;
  notEvidenceFor: readonly string[];
};

export type GnmCoverageEntry = {
  kind: "emotion" | "viseme";
  name: string;
  canonicalName: string;
  requestedName: string;
  usedFallback: boolean;
  status: GnmCoverageStatus;
  gnmLabels: readonly GnmSemanticLabel[];
  openxrChannels: readonly OpenXrChannel[];
  missingRegions: readonly string[];
  reasons: readonly string[];
  relevantPcaRegions: readonly string[];
  claimScope: typeof GNM_EXPRESSION_CLAIM_SCOPE;
  notEvidenceFor: readonly string[];
};

export type GnmCoverageReport = {
  entries: readonly GnmCoverageEntry[];
  pcaRegionDims: GnmHeadPcaRegionDims;
  totals: {
    total: number;
    emotions: number;
    visemes: number;
    clean: number;
    composite: number;
    requiresRegionalPcaFit: number;
  };
  claimScope: typeof GNM_EXPRESSION_CLAIM_SCOPE;
  notEvidenceFor: readonly string[];
};

type AuthoredExpression = {
  gnm: Partial<Record<GnmSemanticLabel, number>>;
  openxr: Partial<Record<OpenXrChannel, number>>;
};

// ---------------------------------------------------------------------------
// Alias resolution
// ---------------------------------------------------------------------------

const EMOTION_ALIASES: Readonly<Record<string, GnmCanonicalEmotion>> = {
  neutral: "neutral",
  calm: "neutral",
  anxious: "anxious",
  concerned: "anxious",
  distressed: "distressed",
  sad: "distressed",
  angry: "angry",
  frustrated: "angry",
  happy: "happy",
  relieved: "happy",
  reassured: "happy",
  surprised: "surprised",
  surprise: "surprised",
  pain: "pain",
  wincing: "pain",
};

function normalizeEmotionKey(raw: string): string {
  return raw.trim().toLowerCase();
}

export function resolveGnmEmotion(emotion: string): {
  requestedEmotion: string;
  canonicalEmotion: GnmCanonicalEmotion;
  usedFallback: boolean;
} {
  const direct = EMOTION_ALIASES[normalizeEmotionKey(emotion)];
  if (direct !== undefined) {
    return { requestedEmotion: emotion, canonicalEmotion: direct, usedFallback: false };
  }
  // Accept a literal slash group such as "anxious/concerned" by its first
  // resolvable side; the individual aliases above are the primary contract.
  for (const side of emotion.split("/")) {
    const resolvedSide = EMOTION_ALIASES[normalizeEmotionKey(side)];
    if (resolvedSide !== undefined) {
      return { requestedEmotion: emotion, canonicalEmotion: resolvedSide, usedFallback: false };
    }
  }
  return { requestedEmotion: emotion, canonicalEmotion: "neutral", usedFallback: true };
}

const TOKEN_TO_CANONICAL_VISEME: Readonly<Record<GnmVisemeToken, GnmCanonicalViseme>> = {
  rest: "rest",
  sil: "rest",
  closed: "closed",
  PP: "closed",
  teeth: "teeth",
  SS: "teeth",
  FV: "teeth",
  rounded: "rounded",
  OU: "rounded",
  wide: "wide",
  E: "wide",
  IH: "wide",
  mid: "mid",
  L: "mid",
  open: "open",
  AA: "open",
  OH: "open",
};

function normalizeVisemeToken(raw: string): GnmVisemeToken | null {
  let text = raw.trim();
  if (text.toLowerCase().startsWith("viseme_")) text = text.slice("viseme_".length);
  const lower = text.toLowerCase();
  if (lower === "silence") return "sil";
  if (lower === "rest" || lower === "sil" || lower === "closed" || lower === "teeth") return lower;
  if (lower === "rounded" || lower === "wide" || lower === "mid" || lower === "open") return lower;
  const upper = text.toUpperCase();
  if (
    upper === "PP" ||
    upper === "SS" ||
    upper === "FV" ||
    upper === "OU" ||
    upper === "E" ||
    upper === "IH" ||
    upper === "L" ||
    upper === "AA" ||
    upper === "OH"
  ) {
    return upper;
  }
  return null;
}

export function resolveGnmViseme(viseme: string): {
  requestedViseme: string;
  visemeToken: GnmVisemeToken;
  canonicalViseme: GnmCanonicalViseme;
  usedFallback: boolean;
} {
  const token = normalizeVisemeToken(viseme);
  if (token === null) {
    return { requestedViseme: viseme, visemeToken: "rest", canonicalViseme: "rest", usedFallback: true };
  }
  return {
    requestedViseme: viseme,
    visemeToken: token,
    canonicalViseme: TOKEN_TO_CANONICAL_VISEME[token],
    usedFallback: false,
  };
}

function isSealedCanonicalViseme(canonical: GnmCanonicalViseme): boolean {
  // Mirrors lip-seal-drive.ts SEALED = {pp, sil, silence, rest, closed}.
  return canonical === "rest" || canonical === "closed";
}

function sealKindForCanonicalViseme(canonical: GnmCanonicalViseme): false | "rest" | "closed" {
  if (canonical === "rest") return "rest";
  if (canonical === "closed") return "closed";
  return false;
}

// ---------------------------------------------------------------------------
// Authored rows. Every left/right pair carries identical values (symmetry).
// ---------------------------------------------------------------------------

const EMOTION_ROWS: Readonly<Record<GnmCanonicalEmotion, AuthoredExpression>> = {
  neutral: { gnm: {}, openxr: {} },
  anxious: {
    // Pressed lips: no GNM label presses without parting (measured gaps are
    // all positive), so semantic lip content stays near zero (est. ~0.35 mm,
    // under the 0.66 mm sealed budget); the OpenXR pressor carries the press.
    gnm: { squint: 0.2, compress_face: 0.15 },
    openxr: {
      inner_brow_raiser_l: 0.75,
      inner_brow_raiser_r: 0.75,
      brow_lowerer_l: 0.45,
      brow_lowerer_r: 0.45,
      lid_tightener_l: 0.4,
      lid_tightener_r: 0.4,
      cheek_raiser_l: 0.25,
      cheek_raiser_r: 0.25,
      lip_pressor_l: 0.45,
      lip_pressor_r: 0.45,
      lip_tightener_l: 0.35,
      lip_tightener_r: 0.35,
      lips_toward: 0.2,
      lip_corner_depressor_l: 0.3,
      lip_corner_depressor_r: 0.3,
      chin_raiser_b: 0.2,
      chin_raiser_t: 0.2,
      nose_wrinkler_l: 0.1,
      nose_wrinkler_r: 0.1,
    },
  },
  distressed: {
    // Est. ~0.74 mm (<= 2 bound): corners_down 1.18 mm at weight 1.0 scaled down.
    gnm: { corners_down: 0.35, squint: 0.2, compress_face: 0.12 },
    openxr: {
      inner_brow_raiser_l: 0.85,
      inner_brow_raiser_r: 0.85,
      outer_brow_raiser_l: 0.25,
      outer_brow_raiser_r: 0.25,
      brow_lowerer_l: 0.15,
      brow_lowerer_r: 0.15,
      lip_corner_depressor_l: 0.85,
      lip_corner_depressor_r: 0.85,
      chin_raiser_b: 0.45,
      chin_raiser_t: 0.45,
      lower_lip_depressor_l: 0.3,
      lower_lip_depressor_r: 0.3,
      lid_tightener_l: 0.2,
      lid_tightener_r: 0.2,
      upper_lid_raiser_l: 0.15,
      upper_lid_raiser_r: 0.15,
      lip_pressor_l: 0.15,
      lip_pressor_r: 0.15,
    },
  },
  angry: {
    // Est. ~3.0 mm (<= 4 bound): snarl/disgust scaled to their measured gaps.
    gnm: {
      snarl: 0.15,
      disgust: 0.35,
      squint: 0.3,
      compress_face: 0.2,
    },
    openxr: {
      brow_lowerer_l: 0.9,
      brow_lowerer_r: 0.9,
      upper_lip_raiser_l: 0.7,
      upper_lip_raiser_r: 0.7,
      nose_wrinkler_l: 0.7,
      nose_wrinkler_r: 0.7,
      lip_pressor_l: 0.65,
      lip_pressor_r: 0.65,
      lip_tightener_l: 0.6,
      lip_tightener_r: 0.6,
      lid_tightener_l: 0.65,
      lid_tightener_r: 0.65,
      cheek_raiser_l: 0.35,
      cheek_raiser_r: 0.35,
      jaw_thrust: 0.35,
      chin_raiser_b: 0.3,
      chin_raiser_t: 0.3,
      lip_corner_depressor_l: 0.45,
      lip_corner_depressor_r: 0.45,
      lips_toward: 0.15,
    },
  },
  happy: {
    // Est. ~6.6 mm (<= 9 bound): happy/smile_wide scaled to measured gaps.
    gnm: { happy: 0.55, smile_wide: 0.12, squint: 0.3 },
    openxr: {
      lip_corner_puller_l: 0.85,
      lip_corner_puller_r: 0.85,
      dimpler_l: 0.3,
      dimpler_r: 0.3,
      cheek_raiser_l: 0.65,
      cheek_raiser_r: 0.65,
      lid_tightener_l: 0.25,
      lid_tightener_r: 0.25,
      lip_stretcher_l: 0.4,
      lip_stretcher_r: 0.4,
      lower_lip_depressor_l: 0.2,
      lower_lip_depressor_r: 0.2,
      jaw_drop: 0.12,
      outer_brow_raiser_l: 0.15,
      outer_brow_raiser_r: 0.15,
    },
  },
  surprised: {
    // Est. ~11.0 mm (9-12 bound, centred for decoder sampling variance).
    // No stretch_face: it measures +28.82 mm (wide-open jaw), which would
    // read as a stretched smile, not surprise.
    gnm: { surprise: 1.0, platysma: 0.2 },
    openxr: {
      outer_brow_raiser_l: 0.85,
      outer_brow_raiser_r: 0.85,
      inner_brow_raiser_l: 0.65,
      inner_brow_raiser_r: 0.65,
      upper_lid_raiser_l: 0.8,
      upper_lid_raiser_r: 0.8,
      jaw_drop: 0.28,
      lip_stretcher_l: 0.35,
      lip_stretcher_r: 0.35,
      lower_lip_depressor_l: 0.4,
      lower_lip_depressor_r: 0.4,
    },
  },
  // Pain (PSPI-style action units): AU4 brow lowerer, AU6/7 cheek raiser +
  // lid tightener, AU9/10 nose wrinkler + upper lip raiser, plus eye closure.
  // Distinct from anger (no jaw thrust / strong lip press) and from sadness
  // (no inner-brow raise / chin raise as the lead action).
  pain: {
    // Est. ~4.3 mm (<= 6 bound), distinct from angry (~3.0 mm) by gap and ratio.
    gnm: {
      squint: 0.35,
      snarl: 0.24,
      disgust: 0.45,
      compress_face: 0.2,
    },
    openxr: {
      brow_lowerer_l: 0.9,
      brow_lowerer_r: 0.9,
      cheek_raiser_l: 0.85,
      cheek_raiser_r: 0.85,
      lid_tightener_l: 0.85,
      lid_tightener_r: 0.85,
      nose_wrinkler_l: 0.8,
      nose_wrinkler_r: 0.8,
      upper_lip_raiser_l: 0.75,
      upper_lip_raiser_r: 0.75,
      eyes_closed_l: 0.55,
      eyes_closed_r: 0.55,
      lip_pressor_l: 0.35,
      lip_pressor_r: 0.35,
      lips_toward: 0.2,
      chin_raiser_b: 0.25,
      chin_raiser_t: 0.25,
      lip_corner_depressor_l: 0.3,
      lip_corner_depressor_r: 0.3,
      lower_lip_depressor_l: 0.2,
      lower_lip_depressor_r: 0.2,
    },
  },
};

type VisemeRow = AuthoredExpression;

const VISEME_ROWS: Readonly<Record<GnmVisemeToken, VisemeRow>> = {
  // rest/sil: relaxed closed mouth. Neutral is already sealed, so the
  // semantic blend is zero and OpenXR carries no pressor floor (near-zero).
  rest: { gnm: {}, openxr: {} },
  sil: { gnm: {}, openxr: {} },
  // closed/PP: semantic blend is also zero (every lip-moving label measures
  // a positive opening gap; active press needs a regional fit). The press
  // itself is carried by the OpenXR lips_toward/lip_pressor floors below.
  closed: {
    gnm: {},
    openxr: {
      lips_toward: 0.8,
      lip_pressor_l: 0.9,
      lip_pressor_r: 0.9,
      lip_tightener_l: 0.65,
      lip_tightener_r: 0.65,
      lip_suck_lb: 0.4,
      lip_suck_lt: 0.4,
      lip_suck_rb: 0.4,
      lip_suck_rt: 0.4,
    },
  },
  PP: {
    gnm: {},
    openxr: {
      lips_toward: 0.85,
      lip_pressor_l: 0.95,
      lip_pressor_r: 0.95,
      lip_tightener_l: 0.7,
      lip_tightener_r: 0.7,
      lip_suck_lb: 0.35,
      lip_suck_lt: 0.35,
      lip_suck_rb: 0.35,
      lip_suck_rt: 0.35,
    },
  },
  teeth: {
    // Est. ~3.0 mm (teeth target 2-4). stretch_face is a wide-open-jaw label
    // (+28.82 mm), so it appears only at trace weight here, never as teeth.
    gnm: { smile_wide: 0.2, stretch_face: 0.03 },
    openxr: {
      jaw_drop: 0.06,
      lip_stretcher_l: 0.55,
      lip_stretcher_r: 0.55,
      lip_corner_puller_l: 0.35,
      lip_corner_puller_r: 0.35,
      lips_toward: 0.15,
      lip_tightener_l: 0.3,
      lip_tightener_r: 0.3,
      lower_lip_depressor_l: 0.1,
      lower_lip_depressor_r: 0.1,
      upper_lip_raiser_l: 0.1,
      upper_lip_raiser_r: 0.1,
    },
  },
  SS: {
    // Est. ~3.2 mm, consistent with the teeth group (2-4 mm).
    gnm: { smile_wide: 0.2, stretch_face: 0.035 },
    openxr: {
      jaw_drop: 0.05,
      lip_stretcher_l: 0.65,
      lip_stretcher_r: 0.65,
      lip_tightener_l: 0.2,
      lip_tightener_r: 0.2,
      lips_toward: 0.1,
      lip_corner_puller_l: 0.2,
      lip_corner_puller_r: 0.2,
    },
  },
  // FV has no labiodental GNM label; snarl approximates upper teeth on the
  // lower lip. Honest coverage for FV is requires_regional_pca_fit.
  FV: {
    // Est. ~3.0 mm, consistent with the teeth group (2-4 mm).
    gnm: { smile_wide: 0.12, stretch_face: 0.03, snarl: 0.08 },
    openxr: {
      jaw_drop: 0.06,
      upper_lip_raiser_l: 0.45,
      upper_lip_raiser_r: 0.45,
      lower_lip_depressor_l: 0.35,
      lower_lip_depressor_r: 0.35,
      chin_raiser_t: 0.2,
      lips_toward: 0.1,
      lip_tightener_l: 0.15,
      lip_tightener_r: 0.15,
    },
  },
  rounded: {
    // Est. ~5.3 mm: pucker/funneler scaled to measured gaps (funneler +15.12).
    gnm: { pucker: 0.45, funneler: 0.12, blow: 0.15 },
    openxr: {
      lip_funneler_lb: 0.85,
      lip_funneler_lt: 0.85,
      lip_funneler_rb: 0.85,
      lip_funneler_rt: 0.85,
      lip_pucker_l: 0.7,
      lip_pucker_r: 0.7,
      lips_toward: 0.8,
      jaw_drop: 0.1,
      lip_tightener_l: 0.25,
      lip_tightener_r: 0.25,
    },
  },
  OU: {
    // Est. ~5.0 mm, consistent with the rounded group.
    gnm: { pucker: 0.42, funneler: 0.12, blow: 0.12 },
    openxr: {
      lip_funneler_lb: 0.8,
      lip_funneler_lt: 0.8,
      lip_funneler_rb: 0.8,
      lip_funneler_rt: 0.8,
      lip_pucker_l: 0.65,
      lip_pucker_r: 0.65,
      lips_toward: 0.75,
      jaw_drop: 0.1,
      lip_tightener_l: 0.2,
      lip_tightener_r: 0.2,
    },
  },
  wide: {
    // Est. ~8.2 mm: smile_wide dominant; stretch_face only at trace weight
    // (at 0.55 it alone would measure ~15.8 mm, collapsing wide into open).
    gnm: { smile_wide: 0.65, stretch_face: 0.04 },
    openxr: {
      lip_stretcher_l: 0.8,
      lip_stretcher_r: 0.8,
      lip_corner_puller_l: 0.55,
      lip_corner_puller_r: 0.55,
      jaw_drop: 0.14,
      lower_lip_depressor_l: 0.2,
      lower_lip_depressor_r: 0.2,
      upper_lip_raiser_l: 0.15,
      upper_lip_raiser_r: 0.15,
      lips_toward: 0.05,
    },
  },
  E: {
    // Est. ~8.7 mm, consistent with the wide group.
    gnm: { smile_wide: 0.68, stretch_face: 0.045 },
    openxr: {
      lip_stretcher_l: 0.85,
      lip_stretcher_r: 0.85,
      lip_corner_puller_l: 0.6,
      lip_corner_puller_r: 0.6,
      jaw_drop: 0.14,
      lower_lip_depressor_l: 0.15,
      lower_lip_depressor_r: 0.15,
    },
  },
  IH: {
    // Est. ~7.8 mm, consistent with the wide group.
    gnm: { smile_wide: 0.6, stretch_face: 0.045 },
    openxr: {
      lip_stretcher_l: 0.65,
      lip_stretcher_r: 0.65,
      lip_corner_puller_l: 0.4,
      lip_corner_puller_r: 0.4,
      jaw_drop: 0.12,
      lower_lip_depressor_l: 0.1,
      lower_lip_depressor_r: 0.1,
      upper_lip_raiser_l: 0.1,
      upper_lip_raiser_r: 0.1,
    },
  },
  mid: {
    // Est. ~11.0 mm: stretch_face+surprise lower the jaw with the tongue
    // staying behind the lower teeth. tongue_center is NOT used as a jaw
    // opener here: it is a measured tongue-out label (tongue front crosses
    // the lower teeth near weight 0.25; see GNM_TONGUE_CENTER_CAP). The
    // surprise weight is kept low and stretch_face carries the opening, so
    // the surprised-emotion union blend (surprise saturates at 1.0) still
    // orders above wide. stretch_face+surprise also move brow/eyes, so mid
    // still needs a regional fit (see coverage).
    gnm: { stretch_face: 0.33, surprise: 0.12, blow: 0.15 },
    openxr: {
      jaw_drop: 0.16,
      lower_lip_depressor_l: 0.3,
      lower_lip_depressor_r: 0.3,
      lip_stretcher_l: 0.25,
      lip_stretcher_r: 0.25,
      tongue_up: 0.35,
      tongue_down: 0.1,
      lips_toward: 0.05,
    },
  },
  L: {
    // Est. ~12.5 mm, consistent with the mid group: the same
    // stretch_face+surprise jaw recipe as mid, plus tongue_center 0.10
    // (<= 0.15 and <= GNM_TONGUE_CENTER_CAP) for the tongue gesture only.
    // tongue_center does not open the jaw (see GNM_TONGUE_CENTER_CAP).
    gnm: { stretch_face: 0.33, surprise: 0.12, blow: 0.15, tongue_center: 0.1 },
    openxr: {
      tongue_up: 0.85,
      jaw_drop: 0.15,
      lower_lip_depressor_l: 0.25,
      lower_lip_depressor_r: 0.25,
      lip_stretcher_l: 0.1,
      lip_stretcher_r: 0.1,
    },
  },
  open: {
    // Est. ~15.0 mm (open target 14-16): stretch_face+surprise lower the jaw
    // with the tongue staying behind the lower teeth. No tongue_center: it
    // is a measured tongue-out label, not a jaw opener (see
    // GNM_TONGUE_CENTER_CAP). Note stretch_face+surprise also move the brow
    // and eyes, so open still needs a regional fit (see coverage).
    gnm: { stretch_face: 0.4, surprise: 0.3, blow: 0.25 },
    openxr: {
      jaw_drop: 0.3,
      lower_lip_depressor_l: 0.55,
      lower_lip_depressor_r: 0.55,
      lip_stretcher_l: 0.2,
      lip_stretcher_r: 0.2,
      tongue_down: 0.4,
      tongue_out: 0.1,
    },
  },
  AA: {
    // Est. ~15.0 mm after the soft-knee opening cap (uncapped ~15.5 mm),
    // consistent with the open group: stretch_face+surprise jaw opening, no
    // tongue_center (a tongue-out label, not a jaw opener).
    gnm: { stretch_face: 0.42, surprise: 0.3, blow: 0.2 },
    openxr: {
      jaw_drop: 0.3,
      lower_lip_depressor_l: 0.6,
      lower_lip_depressor_r: 0.6,
      tongue_down: 0.45,
      tongue_out: 0.12,
      lip_stretcher_l: 0.15,
      lip_stretcher_r: 0.15,
    },
  },
  OH: {
    // Est. ~14.9 mm, consistent with the open group (rounded open vowel):
    // stretch_face+surprise jaw opening plus funneler/pucker rounding, no
    // tongue_center (a tongue-out label, not a jaw opener).
    gnm: { stretch_face: 0.32, surprise: 0.24, funneler: 0.15, pucker: 0.1, blow: 0.15 },
    openxr: {
      jaw_drop: 0.24,
      lip_funneler_lb: 0.65,
      lip_funneler_lt: 0.65,
      lip_funneler_rb: 0.65,
      lip_funneler_rt: 0.65,
      lip_pucker_l: 0.55,
      lip_pucker_r: 0.55,
      lips_toward: 0.6,
      lower_lip_depressor_l: 0.35,
      lower_lip_depressor_r: 0.35,
      tongue_down: 0.25,
    },
  },
};

// ---------------------------------------------------------------------------
// Pure helpers: clamping, scaling, union-blending, anatomical caps.
// ---------------------------------------------------------------------------

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function evidenceFields(): {
  claimScope: typeof GNM_EXPRESSION_CLAIM_SCOPE;
  notEvidenceFor: readonly string[];
} {
  return {
    claimScope: GNM_EXPRESSION_CLAIM_SCOPE,
    notEvidenceFor: [...GNM_EXPRESSION_NOT_EVIDENCE_FOR],
  };
}

function scaleWeights<K extends string>(
  source: Partial<Record<K, number>>,
  scale: number,
): Partial<Record<K, number>> {
  const out: Partial<Record<K, number>> = {};
  for (const key of Object.keys(source) as K[]) {
    const authored = source[key];
    if (authored === undefined) continue;
    const scaled = clamp01(authored) * scale;
    if (scaled > 0) out[key] = scaled;
  }
  return out;
}

/** Union blend a + b - a*b: monotonic, stays in [0, 1], never below either. */
function unionWeights<K extends string>(
  first: Partial<Record<K, number>>,
  second: Partial<Record<K, number>>,
): Partial<Record<K, number>> {
  const out: Partial<Record<K, number>> = {};
  const keys = new Set<K>([...(Object.keys(first) as K[]), ...(Object.keys(second) as K[])]);
  for (const key of keys) {
    const a = clamp01(first[key] ?? 0);
    const b = clamp01(second[key] ?? 0);
    const blended = a + b - a * b;
    if (blended > 0) out[key] = blended;
  }
  return out;
}

function lerpValue(from: number, to: number, progress: number): number {
  return from + (to - from) * progress;
}

function lerpWeights<K extends string>(
  first: Partial<Record<K, number>>,
  second: Partial<Record<K, number>>,
  progress: number,
): Partial<Record<K, number>> {
  const out: Partial<Record<K, number>> = {};
  const keys = new Set<K>([...(Object.keys(first) as K[]), ...(Object.keys(second) as K[])]);
  for (const key of keys) {
    const blended = lerpValue(first[key] ?? 0, second[key] ?? 0, progress);
    const clamped = clamp01(blended);
    if (clamped > 0) out[key] = clamped;
  }
  return out;
}

function pruneZeros<K extends string>(record: Partial<Record<K, number>>): Partial<Record<K, number>> {
  const out: Partial<Record<K, number>> = {};
  for (const key of Object.keys(record) as K[]) {
    const value = record[key];
    if (value === undefined) continue;
    const clamped = clamp01(value);
    if (clamped > 0) out[key] = clamped;
  }
  return out;
}

type GnmSealKind = false | "rest" | "closed";

function applyOpenXrAnatomicalCaps(
  input: Partial<Record<OpenXrChannel, number>>,
  seal: GnmSealKind,
): Partial<Record<OpenXrChannel, number>> {
  const out = pruneZeros(input);
  if (seal !== false) {
    for (const channel of GNM_LIP_PARTING_OPENXR_CHANNELS) {
      delete out[channel];
    }
    delete out.jaw_drop;
    // Closed-lip smile is valid on sealed frames: corner puller/dimpler do
    // not part the lips, but stay capped at a moderate level.
    for (const channel of [
      "lip_corner_puller_l",
      "lip_corner_puller_r",
      "dimpler_l",
      "dimpler_r",
    ] as const) {
      const value = out[channel];
      if (value !== undefined) out[channel] = Math.min(value, GNM_SEALED_SMILE_CAP);
    }
    // Only closed/PP gets the active-press floors. rest/sil is a relaxed
    // closed mouth: no floor, its OpenXR weights stay near zero.
    if (seal === "closed") {
      out.lips_toward = Math.max(out.lips_toward ?? 0, 0.8);
      out.lip_pressor_l = Math.max(out.lip_pressor_l ?? 0, 0.9);
      out.lip_pressor_r = Math.max(out.lip_pressor_r ?? 0, 0.9);
    }
    return pruneZeros(out);
  }

  // Mutually antagonistic resolution, applied AFTER combining: a strong lip
  // pressor attenuates jaw opening and funneler/pucker channels, and the
  // resulting jaw opening in turn attenuates the pressor. Both can coexist
  // at moderate values; neither can sit at full strength against the other.
  const pressor = out.lip_pressor_l ?? 0;
  const apertureFactor = 1 - 0.75 * pressor;
  const jawDropRaw = out.jaw_drop ?? 0;
  const jawDrop = Math.min(GNM_MOUTH_OPEN_CAP, jawDropRaw * apertureFactor);
  if (jawDrop > 0) {
    out.jaw_drop = jawDrop;
  } else {
    delete out.jaw_drop;
  }
  for (const channel of [
    "lip_funneler_lb",
    "lip_funneler_lt",
    "lip_funneler_rb",
    "lip_funneler_rt",
  ] as const) {
    const value = out[channel];
    if (value !== undefined) out[channel] = value * apertureFactor;
  }
  const puckerFactor = 1 - 0.5 * pressor;
  for (const channel of ["lip_pucker_l", "lip_pucker_r"] as const) {
    const value = out[channel];
    if (value !== undefined) out[channel] = value * puckerFactor;
  }
  const jawRatio = GNM_MOUTH_OPEN_CAP > 0 ? jawDrop / GNM_MOUTH_OPEN_CAP : 0;
  const pressorFactor = 1 - 0.4 * jawRatio;
  if (out.lip_pressor_l !== undefined) out.lip_pressor_l = out.lip_pressor_l * pressorFactor;
  if (out.lip_pressor_r !== undefined) out.lip_pressor_r = out.lip_pressor_r * pressorFactor;

  // Tongue safety: tongue_out (and sideways tongue) are limited by the jaw
  // opening that actually survived the caps above, so the tongue cannot be
  // asked to pass through closed teeth. tongue_up (tip behind upper teeth,
  // e.g. L) is not tongue_out and is not limited by this rule.
  const tongueLimit = Math.min(GNM_TONGUE_OUT_CAP, jawDrop * GNM_TONGUE_OUT_PER_JAW_DROP);
  for (const channel of ["tongue_out", "tongue_left", "tongue_right"] as const) {
    const value = out[channel];
    if (value === undefined) continue;
    const limited = Math.min(value, tongueLimit);
    if (limited > 0) {
      out[channel] = limited;
    } else {
      delete out[channel];
    }
  }
  return pruneZeros(out);
}

/** Labels allowed to survive a sealed frame (upper-face, tiny measured gaps). */
const GNM_SEALED_ALLOWED_LABELS: readonly GnmSemanticLabel[] = ["squint", "compress_face"];

/**
 * Opening cap on the semantic side: when the estimated weighted-sum gap
 * exceeds the 15 mm soft knee, scale down only the lip-parting labels
 * (`GNM_LIP_PARTING_SEMANTIC_LABELS`). The target is continuous and
 * monotonic in the uncapped estimate: it equals the estimate at the knee
 * (15 mm, so there is no jump as the estimate crosses the knee) and
 * approaches 15.5 mm from below as the uncapped estimate grows, staying
 * under `GNM_MAX_OPENING_CAP_MM` (16 mm) while preserving ordering among
 * over-knee blends instead of collapsing onto a hard cap.
 */
function applyGnmOpeningCap(
  input: Partial<Record<GnmSemanticLabel, number>>,
): Partial<Record<GnmSemanticLabel, number>> {
  const out = pruneZeros(input);
  const estimated = estimateGnmLipGapMm(out);
  const kneeMm = 15;
  const asymptoteMm = 15.5;
  if (estimated <= kneeMm) return out;
  const parting = new Set<GnmSemanticLabel>(GNM_LIP_PARTING_SEMANTIC_LABELS);
  let minorGap = 0;
  for (const label of GNM_SEMANTIC_LABELS) {
    if (!parting.has(label)) minorGap += (out[label] ?? 0) * GNM_LIP_GAP_MM[label];
  }
  const majorGap = estimated - minorGap;
  if (majorGap <= 0) return out;
  const excessOverKnee = estimated - kneeMm;
  const target = asymptoteMm - (asymptoteMm - kneeMm) * Math.exp(-excessOverKnee / 8);
  const desiredMajor = Math.max(0, target - minorGap);
  const factor = desiredMajor / majorGap;
  for (const label of GNM_LIP_PARTING_SEMANTIC_LABELS) {
    const value = out[label];
    if (value !== undefined) out[label] = value * factor;
  }
  return pruneZeros(out);
}

function applyGnmAnatomicalCaps(
  input: Partial<Record<GnmSemanticLabel, number>>,
  sealed: boolean,
): Partial<Record<GnmSemanticLabel, number>> {
  const pruned = pruneZeros(input);
  if (!sealed) {
    // Semantic tongue safety cap, applied AFTER combining in every public
    // output (this is the single chokepoint for emotion, viseme, blend, and
    // interpolation weights): tongue_center is a measured tongue-out label,
    // so clamp it to GNM_TONGUE_CENTER_CAP (0.2; the tongue front crosses
    // the lower teeth only near weight 0.25). The opening cap below can
    // only scale it further down.
    const tongueCapped = { ...pruned };
    const tongueCenter = tongueCapped.tongue_center;
    if (tongueCenter !== undefined) {
      tongueCapped.tongue_center = Math.min(tongueCenter, GNM_TONGUE_CENTER_CAP);
    }
    return applyGnmOpeningCap(tongueCapped);
  }
  // Sealed frame: neutral is already sealed, so suppress every lip-moving
  // label except squint/compress_face, scaled in proportion to fit the
  // sealed budget (estimated <= GNM_SEALED_LIP_GAP_BUDGET_MM <= 0.66 mm).
  // tongue_center therefore stays 0 on sealed frames.
  const out: Partial<Record<GnmSemanticLabel, number>> = {};
  for (const label of GNM_SEALED_ALLOWED_LABELS) {
    const value = pruned[label];
    if (value !== undefined) out[label] = value;
  }
  const estimated = estimateGnmLipGapMm(out);
  if (estimated > GNM_SEALED_LIP_GAP_BUDGET_MM) {
    const factor = GNM_SEALED_LIP_GAP_BUDGET_MM / estimated;
    for (const label of GNM_SEALED_ALLOWED_LABELS) {
      const value = out[label];
      if (value !== undefined) out[label] = value * factor;
    }
  }
  return pruneZeros(out);
}

// ---------------------------------------------------------------------------
// Public mappers
// ---------------------------------------------------------------------------

export function mapGnmEmotion(emotion: string, intensity = 1): GnmEmotionExpression {
  const resolved = resolveGnmEmotion(emotion);
  const clampedIntensity = clamp01(intensity);
  // `reassured` resolves to happy but is a mild soft smile (repo cheekTension
  // .18), not the full-strength broad grin: scale the happy row down and
  // expose the applied scale in the result.
  const aliasScale =
    normalizeEmotionKey(resolved.requestedEmotion) === "reassured" ? GNM_REASSURED_ALIAS_SCALE : 1;
  const appliedScale = clampedIntensity * aliasScale;
  const row = EMOTION_ROWS[resolved.canonicalEmotion];
  const gnmWeights = applyGnmAnatomicalCaps(scaleWeights(row.gnm, appliedScale), false);
  const openxrWeights = applyOpenXrAnatomicalCaps(scaleWeights(row.openxr, appliedScale), false);
  return {
    requestedEmotion: resolved.requestedEmotion,
    canonicalEmotion: resolved.canonicalEmotion,
    usedFallback: resolved.usedFallback,
    intensity: clampedIntensity,
    aliasScale,
    appliedScale,
    gnmWeights,
    openxrWeights,
    ...evidenceFields(),
  };
}

export function mapGnmViseme(viseme: string): GnmVisemeExpression {
  const resolved = resolveGnmViseme(viseme);
  const row = VISEME_ROWS[resolved.visemeToken];
  const sealed = isSealedCanonicalViseme(resolved.canonicalViseme);
  const gnmWeights = applyGnmAnatomicalCaps(pruneZeros(row.gnm), sealed);
  const openxrWeights = applyOpenXrAnatomicalCaps(
    pruneZeros(row.openxr),
    sealKindForCanonicalViseme(resolved.canonicalViseme),
  );
  return {
    requestedViseme: resolved.requestedViseme,
    visemeToken: resolved.visemeToken,
    canonicalViseme: resolved.canonicalViseme,
    usedFallback: resolved.usedFallback,
    openness: GNM_VISEME_OPENNESS[resolved.visemeToken],
    sealed,
    gnmWeights,
    openxrWeights,
    ...evidenceFields(),
  };
}

/**
 * Combined speech + emotion blend. Caps and the lip seal are applied AFTER
 * combining, in both outputs: a sealed viseme (rest/sil/closed/PP) wins over
 * any emotion at any intensity, suppressing lip-parting semantic labels
 * (surprise, happy, smile_wide, funneler, pucker, ...) and lip-parting
 * OpenXR channels (jaw_drop, funneler, tongue, ...) while keeping brow/eye
 * emotion channels (e.g. pain brow lowering and eye closure) intact.
 * Unsealed blends are additionally held under the 16 mm opening cap by
 * scaling only the lip-parting semantic labels (see `applyGnmOpeningCap`).
 */
export function blendGnmSpeechEmotion(input: GnmSpeechEmotionInput): GnmSpeechEmotionExpression {
  const emotion = mapGnmEmotion(input.emotion, input.intensity ?? 1);
  const viseme = mapGnmViseme(input.viseme);
  const sealed = viseme.sealed;
  const gnmWeights = applyGnmAnatomicalCaps(
    unionWeights(emotion.gnmWeights, viseme.gnmWeights),
    sealed,
  );
  const openxrWeights = applyOpenXrAnatomicalCaps(
    unionWeights(emotion.openxrWeights, viseme.openxrWeights),
    sealKindForCanonicalViseme(viseme.canonicalViseme),
  );
  return {
    requestedEmotion: emotion.requestedEmotion,
    canonicalEmotion: emotion.canonicalEmotion,
    usedEmotionFallback: emotion.usedFallback,
    requestedViseme: viseme.requestedViseme,
    visemeToken: viseme.visemeToken,
    canonicalViseme: viseme.canonicalViseme,
    usedVisemeFallback: viseme.usedFallback,
    sealed,
    intensity: emotion.intensity,
    aliasScale: emotion.aliasScale,
    appliedScale: emotion.appliedScale,
    openness: viseme.openness,
    gnmWeights,
    openxrWeights,
    ...evidenceFields(),
  };
}

/** Linear interpolation between two emotion states at progress t in [0, 1]. */
export function interpolateGnmEmotionExpression(
  input: GnmEmotionInterpolationInput,
): GnmEmotionInterpolation {
  const progress = clamp01(input.progress);
  const fromExpression = mapGnmEmotion(input.from.emotion, input.from.intensity ?? 1);
  const toExpression = mapGnmEmotion(input.to.emotion, input.to.intensity ?? 1);
  const gnmWeights = applyGnmAnatomicalCaps(
    lerpWeights(fromExpression.gnmWeights, toExpression.gnmWeights, progress),
    false,
  );
  const openxrWeights = applyOpenXrAnatomicalCaps(
    lerpWeights(fromExpression.openxrWeights, toExpression.openxrWeights, progress),
    false,
  );
  return {
    fromRequestedEmotion: fromExpression.requestedEmotion,
    toRequestedEmotion: toExpression.requestedEmotion,
    fromCanonicalEmotion: fromExpression.canonicalEmotion,
    toCanonicalEmotion: toExpression.canonicalEmotion,
    fromUsedFallback: fromExpression.usedFallback,
    toUsedFallback: toExpression.usedFallback,
    usedFallback: fromExpression.usedFallback || toExpression.usedFallback,
    fromIntensity: fromExpression.intensity,
    toIntensity: toExpression.intensity,
    progress,
    gnmWeights,
    openxrWeights,
    ...evidenceFields(),
  };
}

// ---------------------------------------------------------------------------
// Coverage
// ---------------------------------------------------------------------------

type CoverageRow = {
  status: GnmCoverageStatus;
  missingRegions: readonly string[];
  reasons: readonly string[];
  relevantPcaRegions: readonly string[];
};

const EMOTION_COVERAGE: Readonly<Record<GnmCanonicalEmotion, CoverageRow>> = {
  neutral: {
    status: "clean",
    missingRegions: [],
    reasons: ["Zero blend: neutral needs no GNM label and no regional fit."],
    relevantPcaRegions: [],
  },
  anxious: {
    status: "requires_regional_pca_fit",
    missingRegions: [
      "brow (inner/outer brow raiser has no brow-only GNM label)",
      "active lip press with jaw held closed (no label presses without parting lips; neutral pose is already sealed)",
    ],
    reasons: [
      "Worry brow (AU1 inner raise + AU4 lowering) has no brow-only label; squint/compress_face bundle eye and cheek tension.",
      "Measured: every GNM label parts the lips (lips_roll_in +10.55 mm, compress_face +0.83 mm at weight 1.0), so no label approximates lip press/contact. Anxious keeps only trace squint/compress_face (est. ~0.35 mm) semantically; the press itself needs a lower_face_region fit (carried by OpenXR lip_pressor).",
    ],
    relevantPcaRegions: ["left_eye_region", "right_eye_region", "lower_face_region"],
  },
  distressed: {
    status: "requires_regional_pca_fit",
    missingRegions: [
      "brow (inner brow raiser has no brow-only GNM label)",
      "chin raiser / mentalis quiver (no chin-only GNM label)",
    ],
    reasons: [
      "Sadness lead actions are inner-brow raise and chin raise; corners_down covers only the mouth corners (measured +1.18 mm at weight 1.0, scaled to fit the <= 2 mm distressed bound).",
      "No native sad/distressed label exists; the composite needs brow and chin regions fitted separately.",
    ],
    relevantPcaRegions: ["left_eye_region", "right_eye_region", "lower_face_region"],
  },
  angry: {
    status: "composite",
    missingRegions: ["brow (no brow-only label; brow lowering is bundled in squint/snarl samples)"],
    reasons: [
      "Whole-face anger is approximated by blending snarl, disgust, compress_face, and squint at trace weights sized to their measured gaps (est. ~3.0 mm, <= 4 bound); there is no native angry label.",
    ],
    relevantPcaRegions: ["left_eye_region", "right_eye_region", "lower_face_region"],
  },
  happy: {
    status: "clean",
    missingRegions: [],
    reasons: [
      "Native happy and smile_wide labels cover the whole-face smile; squint approximates the cheek-raiser eye narrowing. Measured gaps (happy +9.05, smile_wide +10.9 at weight 1.0) are scaled down so the emotion estimates ~6.6 mm (<= 9 bound).",
    ],
    relevantPcaRegions: ["left_eye_region", "right_eye_region", "lower_face_region"],
  },
  surprised: {
    status: "clean",
    missingRegions: [],
    reasons: [
      "Native surprise label covers the whole-face surprise sample (measured +10.25 mm at weight 1.0, scaled to est. ~10.3 mm inside the 9-12 bound). stretch_face (+28.82 mm, wide-open jaw) is deliberately not used: it would read as a stretched smile.",
    ],
    relevantPcaRegions: ["left_eye_region", "right_eye_region", "lower_face_region"],
  },
  pain: {
    status: "requires_regional_pca_fit",
    missingRegions: [
      "brow (brow lowerer has no brow-only GNM label)",
      "eye closure (lid closure vs lid tightener; squint/wink samples approximate it)",
      "nose wrinkler / upper lip raiser isolation from whole-face snarl",
    ],
    reasons: [
      "No native pain label exists. The PSPI-style combination (AU4 + AU6/7 cheek raiser/lid tightener + AU9/10 nose wrinkler/upper lip raiser + eye closure) must be fitted per region, not taken from a whole-face label sample.",
    ],
    relevantPcaRegions: ["left_eye_region", "right_eye_region", "lower_face_region"],
  },
};

const CANONICAL_VISEME_COVERAGE: Readonly<Record<GnmCanonicalViseme, CoverageRow>> = {
  rest: {
    status: "clean",
    missingRegions: [],
    reasons: [
      "Neutral GNM lips are already in contact (0.66 mm overlap): rest is the zero blend, measured gap 0. No label is added to seal a relaxed closed mouth, and no OpenXR press floor is applied (near-zero weights).",
    ],
    relevantPcaRegions: ["lower_face_region"],
  },
  closed: {
    status: "requires_regional_pca_fit",
    missingRegions: [
      "lip seal with jaw closed (active lip press; no label presses without parting lips, neutral pose is already sealed)",
      "jaw-only control (no jaw-only label)",
    ],
    reasons: [
      "The seal itself is free (neutral is sealed), but active lip press has no label: measured lips_roll_in (+10.55 mm), suck (+1.54 mm), and compress_face (+0.83 mm) all open the lips rather than sealing them, so an active press needs a lower_face_region (150) fit. Semantically closed is the zero blend; the press is carried by the OpenXR lips_toward/lip_pressor floors.",
    ],
    relevantPcaRegions: ["lower_face_region"],
  },
  teeth: {
    status: "composite",
    missingRegions: ["labiodental contact for the FV alias (no labiodental f/v label)"],
    reasons: [
      "Teeth-together shape is composed of smile_wide with only trace stretch_face, sized to the measured 2-4 mm teeth target (stretch_face alone measures +28.82 mm: it is a wide-open-jaw label, not a teeth label). The FV alias specifically has no labiodental label and requires a regional fit.",
    ],
    relevantPcaRegions: ["lower_face_region"],
  },
  rounded: {
    status: "composite",
    missingRegions: [],
    reasons: [
      "Rounded protruded mouth is composed of pucker and funneler labels scaled to their measured gaps (pucker +7.2, funneler +15.12 at weight 1.0) to estimate ~5.3 mm.",
    ],
    relevantPcaRegions: ["lower_face_region"],
  },
  wide: {
    status: "composite",
    missingRegions: [],
    reasons: [
      "Wide teeth-show shape is composed of smile_wide with trace stretch_face, sized to estimate ~8.2 mm (smile_wide +10.9, stretch_face +28.82 at weight 1.0).",
    ],
    relevantPcaRegions: ["lower_face_region"],
  },
  mid: {
    status: "requires_regional_pca_fit",
    missingRegions: [
      "jaw-only control (no jaw-only label)",
      "tongue tip region for the L alias",
      "eye/brow regions bundled inside the stretch_face+surprise label samples",
    ],
    reasons: [
      "Mid-open jaw has no jaw-only label; it is composed of stretch_face+surprise (measured +28.82 and +10.25 mm at weight 1.0), which really lower the jaw (stretch_face drops the lower teeth ~14 mm at weight 1.0) while the tongue stays behind the lower teeth, scaled to est. ~11.0 mm. tongue_center is not used as a jaw opener: it is a tongue-out label (tongue front -5.9 mm at neutral to +17.3 mm at weight 1.0, crossing the lower teeth near weight 0.25). Because stretch_face+surprise also move the brow and eyes, mid still needs a regional (lower_face_region) fit to isolate jaw/lower lip.",
    ],
    relevantPcaRegions: ["lower_face_region", "tongue", "left_eye_region", "right_eye_region"],
  },
  open: {
    status: "requires_regional_pca_fit",
    missingRegions: [
      "jaw-only control (no jaw-only label)",
      "eye/brow regions bundled inside the stretch_face+surprise label samples",
    ],
    reasons: [
      "An open vowel needs jaw opening: stretch_face+surprise at measured-gap-scaled weights (est. ~15.0 mm) really lower the jaw while the tongue stays behind the lower teeth. tongue_center is not used as a jaw opener: it is a tongue-out label (tongue front -5.9 mm at neutral to +17.3 mm at weight 1.0, crossing the lower teeth near weight 0.25; capped at GNM_TONGUE_CENTER_CAP 0.2 in general and 0 here). Because stretch_face+surprise also move the brow and eyes, open still needs a regional fit: a lower_face_region (150) fit is required to isolate jaw/lower lip from the eye regions (100 + 100).",
    ],
    relevantPcaRegions: ["lower_face_region", "tongue", "left_eye_region", "right_eye_region"],
  },
};

const VISEME_TOKEN_COVERAGE_OVERRIDES: Readonly<
  Partial<Record<GnmVisemeToken, { status?: GnmCoverageStatus; extraMissing?: readonly string[]; extraReasons?: readonly string[] }>>
> = {
  FV: {
    status: "requires_regional_pca_fit",
    extraMissing: ["labiodental contact (upper teeth on lower lip; no labiodental f/v label)"],
    extraReasons: [
      "FV (/f/, /v/) needs upper-teeth-to-lower-lip contact; snarl/stretch only approximate it, so a lower_face_region fit is required.",
    ],
  },
  L: {
    status: "requires_regional_pca_fit",
    extraReasons: [
      "L uses the mid stretch_face+surprise jaw recipe plus tongue_center 0.10 (<= 0.15 and <= GNM_TONGUE_CENTER_CAP 0.2) for the tongue gesture only; tongue_center is a measured tongue-out label, not a jaw opener, and a whole-tongue sample, so the raised tongue tip behind the upper teeth still needs a tongue-region fit.",
    ],
  },
  PP: {
    extraReasons: ["PP shares the closed-viseme lip-seal gap above."],
  },
  OH: {
    status: "composite",
    extraReasons: [
      "OH is a rounded open vowel whose jaw opening is stretch_face+surprise (no tongue_center, which is a tongue-out label, not a jaw opener), plus funneler/pucker for rounding.",
    ],
  },
};

function orderedGnmLabels(weights: GnmSemanticWeights): GnmSemanticLabel[] {
  return GNM_SEMANTIC_LABELS.filter((label) => (weights[label] ?? 0) > 0);
}

function orderedOpenxrChannels(weights: OpenXrWeights): OpenXrChannel[] {
  return OPENXR_CHANNELS.filter((channel) => (weights[channel] ?? 0) > 0);
}

export function gnmCoverageForEmotion(emotion: string): GnmCoverageEntry {
  const resolved = resolveGnmEmotion(emotion);
  const row = EMOTION_COVERAGE[resolved.canonicalEmotion];
  // Use the requested emotion so alias scales (e.g. reassured soft smile)
  // are reflected; labels/channels present are unchanged by scaling.
  const expression = mapGnmEmotion(resolved.requestedEmotion, 1);
  return {
    kind: "emotion",
    name: resolved.canonicalEmotion,
    canonicalName: resolved.canonicalEmotion,
    requestedName: resolved.requestedEmotion,
    usedFallback: resolved.usedFallback,
    status: row.status,
    gnmLabels: orderedGnmLabels(expression.gnmWeights),
    openxrChannels: orderedOpenxrChannels(expression.openxrWeights),
    missingRegions: [...row.missingRegions],
    reasons:
      resolved.requestedEmotion.trim().toLowerCase() === resolved.canonicalEmotion
        ? [...row.reasons]
        : [
            `'${resolved.requestedEmotion}' resolves to canonical '${resolved.canonicalEmotion}'.`,
            ...(normalizeEmotionKey(resolved.requestedEmotion) === "reassured"
              ? [
                  `Reassured is a mild soft smile, so the happy row is applied at aliasScale ${GNM_REASSURED_ALIAS_SCALE} instead of full strength.`,
                ]
              : []),
            ...row.reasons,
          ],
    relevantPcaRegions: [...row.relevantPcaRegions],
    ...evidenceFields(),
  };
}

export function gnmCoverageForViseme(viseme: string): GnmCoverageEntry {
  const resolved = resolveGnmViseme(viseme);
  const row = CANONICAL_VISEME_COVERAGE[resolved.canonicalViseme];
  const override = VISEME_TOKEN_COVERAGE_OVERRIDES[resolved.visemeToken];
  const expression = mapGnmViseme(resolved.visemeToken);
  const missingRegions = [...row.missingRegions, ...(override?.extraMissing ?? [])];
  // De-duplicate while preserving authored order.
  const uniqueMissing = [...new Set(missingRegions)];
  return {
    kind: "viseme",
    name: resolved.canonicalViseme,
    canonicalName: resolved.canonicalViseme,
    requestedName: resolved.requestedViseme,
    usedFallback: resolved.usedFallback,
    status: override?.status ?? row.status,
    gnmLabels: orderedGnmLabels(expression.gnmWeights),
    openxrChannels: orderedOpenxrChannels(expression.openxrWeights),
    missingRegions: uniqueMissing,
    reasons: [...row.reasons, ...(override?.extraReasons ?? [])],
    relevantPcaRegions: [...row.relevantPcaRegions],
    ...evidenceFields(),
  };
}

/**
 * Coverage for every canonical emotion and canonical viseme (7 + 7 = 14
 * entries). Alias-specific gaps (e.g. FV labiodental) are available through
 * `gnmCoverageForViseme` / `gnmCoverageForEmotion` for any accepted token.
 */
export function gnmExpressionCoverage(): GnmCoverageReport {
  const emotionEntries = CANONICAL_EMOTIONS.map((emotion) => gnmCoverageForEmotion(emotion));
  const visemeEntries = CANONICAL_VISEMES.map((viseme) => gnmCoverageForViseme(viseme));
  const entries: GnmCoverageEntry[] = [...emotionEntries, ...visemeEntries];
  let clean = 0;
  let composite = 0;
  let requiresRegionalPcaFit = 0;
  for (const entry of entries) {
    if (entry.status === "clean") clean += 1;
    else if (entry.status === "composite") composite += 1;
    else requiresRegionalPcaFit += 1;
  }
  return {
    entries,
    pcaRegionDims: { ...GNM_HEAD_PCA_REGION_DIMS },
    totals: {
      total: entries.length,
      emotions: emotionEntries.length,
      visemes: visemeEntries.length,
      clean,
      composite,
      requiresRegionalPcaFit,
    },
    ...evidenceFields(),
  };
}

// ---------------------------------------------------------------------------
// Authored regional clinical presets (Phase 3B follow-up, additive)
// ---------------------------------------------------------------------------
//
// The coverage report above is unchanged: 6 of the 14 canonical states
// (emotions anxious/distressed/pain, visemes closed/mid/open) still honestly
// report `requires_regional_pca_fit` at the GNM-label level, because GNM
// exposes no brow-only, lip-press-only, jaw-only, or eye-isolation dial.
// This section adds an explicit authored regional calibration layer ON TOP
// of the existing authored rows for exactly those states (and, for
// uniformity, all 14): every preset carries bounded weights for the four
// regions brow / eye_lid / cheek_nasolabial / mouth_jaw, so a future
// regional PCA fit (none run here) or a compact WebXR morph rig can consume
// brow, lid, cheek/nose, and mouth/jaw separately instead of one whole-face
// label sample. The regional values are authored per-region maxima of the
// existing OpenXR rows, sized against the measured lip-gap table above;
// they are not a new decoder measurement, no PCA coefficients were computed,
// and claimScope stays `authored_gnm_expression_mapping`.
//
// Lip-gap and tongue numbers in this layer are estimates from the measured
// per-label table: estimated lip gaps are weighted sums from
// `GNM_LIP_GAP_MM` (the measured per-label table), and tongue clearance /
// tongue-front numbers are estimates interpolated from the measured tongue
// anchors below (-5.9 mm at neutral, +17.3 mm at `tongue_center` weight 1.0).
// That covers the 0.5 mm sealed limit, the 5.5 mm clearance minimum, the
// 5.9 mm neutral clearance, and the sealed preset's estimated 0 mm lip gap.
//
// Clinical-preset tongue invariant: presets zero every tongue-out driver
// (semantic `tongue_center`, OpenXR `tongue_out`/`tongue_left`/`tongue_right`/
// `tongue_up`/`tongue_down`), so tongue protrusion past the lower teeth is
// exactly 0 and the estimated tongue-front clearance stays at the estimated
// neutral value (est. 5.9 mm behind the lower teeth, interpolated from the
// measured tongue anchors; see the tongue estimators below). Jaw opening in
// the presets comes from the existing stretch_face+surprise/jaw_drop rows,
// never from a tongue-out label.

export const GNM_CLINICAL_FACIAL_REGIONS = ["brow", "eye_lid", "cheek_nasolabial", "mouth_jaw"] as const;
export type GnmClinicalFacialRegion = (typeof GNM_CLINICAL_FACIAL_REGIONS)[number];

/** All four regional weights are always present on a clinical preset. */
export type GnmClinicalRegionalWeights = Record<GnmClinicalFacialRegion, number>;

export type GnmClinicalStateKind = "emotion" | "viseme";

/**
 * The 6 of 14 states coverage flags as `requires_regional_pca_fit`, by preset
 * id (`<kind>:<canonicalName>`). These are the states given explicit regional
 * calibration notes below; the other 8 presets carry regional weights too,
 * derived the same way, for a uniform catalog shape.
 */
export const GNM_PREVIOUSLY_REQUIRES_REGIONAL_PCA_FIT_IDS = [
  "emotion:anxious",
  "emotion:distressed",
  "emotion:pain",
  "viseme:closed",
  "viseme:mid",
  "viseme:open",
] as const;
export type GnmPreviouslyRegionalPcaFitId = (typeof GNM_PREVIOUSLY_REQUIRES_REGIONAL_PCA_FIT_IDS)[number];

/**
 * Stricter clinical lip-gap limit (mm) for sealed closed/rest presets,
 * applied to the estimated lip gap: a weighted sum from the measured
 * per-label table `GNM_LIP_GAP_MM`.
 */
export const GNM_CLINICAL_CLOSED_REST_LIP_GAP_MAX_MM = 0.5 as const;
/**
 * Minimum estimated tongue clearance behind the lower teeth (mm); an
 * estimate interpolated from the measured tongue anchors below.
 */
export const GNM_CLINICAL_TONGUE_CLEARANCE_MIN_MM = 5.5 as const;

/**
 * Measured tongue-front anchors (mm relative to the lower teeth, negative =
 * behind the teeth), from the GNM decoder measurements quoted at
 * `GNM_TONGUE_CENTER_CAP`: -5.9 mm at neutral, +17.3 mm at `tongue_center`
 * weight 1.0, roughly linear in between.
 */
export const GNM_TONGUE_FRONT_NEUTRAL_MM = -5.9 as const;
export const GNM_TONGUE_FRONT_AT_TONGUE_CENTER_1_MM = 17.3 as const;

/** Estimated tongue front (mm relative to lower teeth) for semantic weights. */
export function estimateGnmTongueFrontMm(gnmWeights: GnmSemanticWeights): number {
  const weight = clamp01(gnmWeights.tongue_center ?? 0);
  return (
    GNM_TONGUE_FRONT_NEUTRAL_MM +
    (GNM_TONGUE_FRONT_AT_TONGUE_CENTER_1_MM - GNM_TONGUE_FRONT_NEUTRAL_MM) * weight
  );
}
/** Estimated clearance behind the lower teeth (mm); negative means protruding past. */
export function estimateGnmTongueClearanceMm(gnmWeights: GnmSemanticWeights): number {
  return -estimateGnmTongueFrontMm(gnmWeights);
}
/** Estimated protrusion past the lower teeth (mm); 0 when the tongue is behind them. */
export function estimateGnmTongueProtrusionMm(gnmWeights: GnmSemanticWeights): number {
  return Math.max(0, estimateGnmTongueFrontMm(gnmWeights));
}

/**
 * Compact WebXR runtime morph targets (16 max): left/right OpenXR channel
 * pairs from the 68-channel authoring vocabulary are folded into one
 * symmetric target each, and synonyms are merged (lip pressor/tightener/suck
 * into one lip-press target; funneler/pucker into one; nose wrinkler with
 * upper-lip raiser as the AU9/10 nasolabial target). No tongue target is
 * included: clinical presets carry zero tongue protrusion by construction.
 */
export const GNM_COMPACT_WEBXR_MORPH_TARGETS = [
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
export type GnmCompactWebXrMorphTarget = (typeof GNM_COMPACT_WEBXR_MORPH_TARGETS)[number];

/** Runtime morph-target budget for the compact WebXR rig. */
export const GNM_COMPACT_WEBXR_MAX_RUNTIME_MORPH_TARGETS = 16 as const;
/** Reference size (MB) of the 52-morph GNM label set. */
export const GNM_COMPACT_WEBXR_REFERENCE_52_MORPH_MB = 11.12 as const;
/** Reference size (MB) of all 383 HEAD PCA components as morph targets. */
export const GNM_COMPACT_WEBXR_REFERENCE_383_PCA_MB = 81.91 as const;
/**
 * Estimated GLB morph-delta bytes per runtime morph target (position deltas,
 * uncompressed), anchored on the reference figures: both 11.12 MB / 52 morphs
 * and 81.91 MB / 383 PCA components imply ~0.2138 MB per morph delta.
 */
export const GNM_COMPACT_WEBXR_BYTES_PER_MORPH_DELTA: number = Math.round(
  (GNM_COMPACT_WEBXR_REFERENCE_52_MORPH_MB * 1_000_000) / 52,
);

export type GnmClinicalExpressionPreset = {
  id: string;
  kind: GnmClinicalStateKind;
  name: string;
  canonicalName: string;
  requestedName: string;
  usedFallback: boolean;
  sealed: boolean;
  /** Coverage status from the unchanged coverage layer above. */
  coverageStatus: GnmCoverageStatus;
  /** True for the 6 states coverage flags as requiring a regional PCA fit. */
  previouslyRequiredRegionalPcaFit: boolean;
  regions: GnmClinicalRegionalWeights;
  gnmWeights: GnmSemanticWeights;
  openxrWeights: OpenXrWeights;
  compactWeights: Partial<Record<GnmCompactWebXrMorphTarget, number>>;
  morphTargetCount: number;
  estimatedLipGapMm: number;
  tongueFrontMm: number;
  tongueClearanceMm: number;
  tongueProtrusionMm: number;
  regionalCalibrationNotes: readonly string[];
  claimScope: typeof GNM_EXPRESSION_CLAIM_SCOPE;
  notEvidenceFor: readonly string[];
};

export type GnmClinicalExpressionPresetInput =
  | string
  | { kind: "emotion"; name: string }
  | { kind: "viseme"; name: string };

const CLINICAL_REGIONAL_CALIBRATION: Readonly<Record<string, GnmClinicalRegionalWeights>> = {
  "emotion:neutral": { brow: 0, eye_lid: 0, cheek_nasolabial: 0, mouth_jaw: 0 },
  // Flagged: worry brow (inner raise + lowering) isolated from squint/compress
  // whole-face samples; lip press carried in mouth_jaw with jaw held at 0.
  "emotion:anxious": { brow: 0.75, eye_lid: 0.4, cheek_nasolabial: 0.25, mouth_jaw: 0.45 },
  // Flagged: inner-brow raise isolated (no brow-only label); chin raise folded
  // into mouth_jaw (max = corner depressor); cheek/nasolabial explicitly 0.
  "emotion:distressed": { brow: 0.85, eye_lid: 0.2, cheek_nasolabial: 0, mouth_jaw: 0.85 },
  "emotion:angry": { brow: 0.9, eye_lid: 0.65, cheek_nasolabial: 0.7, mouth_jaw: 0.65 },
  "emotion:happy": { brow: 0.15, eye_lid: 0.25, cheek_nasolabial: 0.65, mouth_jaw: 0.85 },
  "emotion:surprised": { brow: 0.85, eye_lid: 0.8, cheek_nasolabial: 0, mouth_jaw: 0.4 },
  // Flagged: PSPI regions split apart — brow lowerer (AU4), lid tightener +
  // eye closure (AU6/7), cheek raiser + nose wrinkle (AU6/9/10) — instead of
  // one whole-face snarl/disgust sample.
  "emotion:pain": { brow: 0.9, eye_lid: 0.85, cheek_nasolabial: 0.85, mouth_jaw: 0.35 },
  "viseme:rest": { brow: 0, eye_lid: 0, cheek_nasolabial: 0, mouth_jaw: 0 },
  // Flagged: active lip press isolated in mouth_jaw (jaw_drop stays 0 in the
  // OpenXR row); the seal itself is the zero semantic blend (neutral GNM lips
  // are already in contact), so the sealed estimated lip gap is 0 mm
  // (estimate from the measured per-label table, weighted sum over {}).
  "viseme:closed": { brow: 0, eye_lid: 0, cheek_nasolabial: 0, mouth_jaw: 0.9 },
  "viseme:teeth": { brow: 0, eye_lid: 0, cheek_nasolabial: 0.1, mouth_jaw: 0.55 },
  "viseme:rounded": { brow: 0, eye_lid: 0, cheek_nasolabial: 0, mouth_jaw: 0.85 },
  "viseme:wide": { brow: 0, eye_lid: 0, cheek_nasolabial: 0.15, mouth_jaw: 0.8 },
  // Flagged: jaw-only isolation in openxrWeights/compactWeights (and the
  // regions derived from them) — brow/eye_lid/cheek explicitly 0 so the
  // eye/brow motion bundled in stretch_face+surprise label samples does not
  // leak into the OpenXR jaw preset. That holds only for
  // openxrWeights/compactWeights: the preset's gnmWeights still use
  // stretch_face+surprise whole-face labels. mouth_jaw carries jaw + lower
  // lip only.
  "viseme:mid": { brow: 0, eye_lid: 0, cheek_nasolabial: 0, mouth_jaw: 0.3 },
  // Flagged: same jaw-only isolation as mid at full opening (only for
  // openxrWeights/compactWeights; gnmWeights still use the whole-face
  // stretch_face+surprise labels); tongue-out drivers are zeroed by the
  // preset builder (see module section header).
  "viseme:open": { brow: 0, eye_lid: 0, cheek_nasolabial: 0, mouth_jaw: 0.55 },
};

const CLINICAL_FLAGGED_CALIBRATION_NOTES: Readonly<Record<string, string>> = {
  "emotion:anxious":
    "Authored regional calibration (no PCA fit run): brow carries the inner-raise/lowering split, eye_lid carries lid tightening, and mouth_jaw carries lip press with the jaw held closed; no whole-face squint/compress_face sample is treated as a brow-only or press-only dial.",
  "emotion:distressed":
    "Authored regional calibration (no PCA fit run): inner-brow raise is isolated in brow, corner depression and chin raise are carried in mouth_jaw, and cheek_nasolabial is explicitly 0; corners_down alone (mouth corners) is not treated as the full distressed pattern.",
  "emotion:pain":
    "Authored regional calibration (no PCA fit run): brow lowerer (AU4), lid tightener plus eye closure (AU6/7), and cheek raiser plus nose wrinkler/upper-lip raise (AU6/9/10) are split into brow, eye_lid, and cheek_nasolabial regions instead of one whole-face snarl/disgust sample.",
  "viseme:closed":
    "Authored regional calibration (no PCA fit run): active lip press is isolated in mouth_jaw with jaw_drop 0; the seal is the zero semantic blend because neutral GNM lips are already in contact, so no lip-moving label is added to seal.",
  "viseme:mid":
    "Authored regional calibration (no PCA fit run): jaw-only isolation in openxrWeights/compactWeights (and regions) — brow, eye_lid, and cheek_nasolabial are explicitly 0 so eye/brow motion bundled in stretch_face+surprise samples does not leak into the OpenXR jaw preset. That holds only for openxrWeights/compactWeights; the preset's gnmWeights still use stretch_face+surprise whole-face labels, which bundle eye/brow motion. mouth_jaw carries jaw drop and lower lip only, with tongue-out drivers zeroed.",
  "viseme:open":
    "Authored regional calibration (no PCA fit run): jaw-only isolation at full opening in openxrWeights/compactWeights (and regions) — brow, eye_lid, and cheek_nasolabial are explicitly 0 so eye/brow motion bundled in stretch_face+surprise samples does not leak into the OpenXR jaw preset. That holds only for openxrWeights/compactWeights; the preset's gnmWeights still use stretch_face+surprise whole-face labels, which bundle eye/brow motion. mouth_jaw carries jaw drop and lower lip only, with tongue-out drivers zeroed so the tongue stays behind the lower teeth.",
};

const REGIONAL_OPENXR_CHANNEL_GROUPS: Readonly<Record<GnmClinicalFacialRegion, readonly OpenXrChannel[]>> = {
  brow: [
    "inner_brow_raiser_l",
    "inner_brow_raiser_r",
    "outer_brow_raiser_l",
    "outer_brow_raiser_r",
    "brow_lowerer_l",
    "brow_lowerer_r",
  ],
  eye_lid: [
    "upper_lid_raiser_l",
    "upper_lid_raiser_r",
    "lid_tightener_l",
    "lid_tightener_r",
    "eyes_closed_l",
    "eyes_closed_r",
  ],
  cheek_nasolabial: [
    "cheek_raiser_l",
    "cheek_raiser_r",
    "cheek_puff_l",
    "cheek_puff_r",
    "cheek_suck_l",
    "cheek_suck_r",
    "nose_wrinkler_l",
    "nose_wrinkler_r",
    // AU10 upper-lip raise belongs with the nasolabial region (see pain note).
    "upper_lip_raiser_l",
    "upper_lip_raiser_r",
  ],
  mouth_jaw: [
    "jaw_drop",
    "jaw_sideways_left",
    "jaw_sideways_right",
    "jaw_thrust",
    "lip_corner_depressor_l",
    "lip_corner_depressor_r",
    "lip_corner_puller_l",
    "lip_corner_puller_r",
    "dimpler_l",
    "dimpler_r",
    "lip_funneler_lb",
    "lip_funneler_lt",
    "lip_funneler_rb",
    "lip_funneler_rt",
    "lip_pressor_l",
    "lip_pressor_r",
    "lip_pucker_l",
    "lip_pucker_r",
    "lip_stretcher_l",
    "lip_stretcher_r",
    "lip_suck_lb",
    "lip_suck_lt",
    "lip_suck_rb",
    "lip_suck_rt",
    "lip_tightener_l",
    "lip_tightener_r",
    "lips_toward",
    "lower_lip_depressor_l",
    "lower_lip_depressor_r",
    "chin_raiser_b",
    "chin_raiser_t",
    "mouth_left",
    "mouth_right",
  ],
};

/**
 * Fallback regional derivation (per-region maximum OpenXR channel) used by
 * the safety validator for inputs that carry no explicit regional weights,
 * e.g. raw `mapGnmEmotion` / `mapGnmViseme` outputs.
 */
function deriveRegionalWeightsFromOpenXr(openxrWeights: OpenXrWeights): GnmClinicalRegionalWeights {
  const regions = {} as GnmClinicalRegionalWeights;
  for (const region of GNM_CLINICAL_FACIAL_REGIONS) {
    let maximum = 0;
    for (const channel of REGIONAL_OPENXR_CHANNEL_GROUPS[region]) {
      const value = openxrWeights[channel];
      if (value !== undefined && Number.isFinite(value) && value > maximum) maximum = value;
    }
    regions[region] = clamp01(maximum);
  }
  return regions;
}

function pairMean(weights: OpenXrWeights, left: OpenXrChannel, right: OpenXrChannel): number {
  return clamp01(((weights[left] ?? 0) + (weights[right] ?? 0)) / 2);
}

function meanOfChannels(weights: OpenXrWeights, channels: readonly OpenXrChannel[]): number {
  if (channels.length === 0) return 0;
  let total = 0;
  for (const channel of channels) total += weights[channel] ?? 0;
  return clamp01(total / channels.length);
}

function deriveCompactWeights(
  openxrWeights: OpenXrWeights,
): Partial<Record<GnmCompactWebXrMorphTarget, number>> {
  const folded: Record<GnmCompactWebXrMorphTarget, number> = {
    brow_inner_raise: pairMean(openxrWeights, "inner_brow_raiser_l", "inner_brow_raiser_r"),
    brow_outer_raise: pairMean(openxrWeights, "outer_brow_raiser_l", "outer_brow_raiser_r"),
    brow_lower: pairMean(openxrWeights, "brow_lowerer_l", "brow_lowerer_r"),
    upper_lid_raise: pairMean(openxrWeights, "upper_lid_raiser_l", "upper_lid_raiser_r"),
    lid_tighten: pairMean(openxrWeights, "lid_tightener_l", "lid_tightener_r"),
    eyes_close: pairMean(openxrWeights, "eyes_closed_l", "eyes_closed_r"),
    cheek_raise: pairMean(openxrWeights, "cheek_raiser_l", "cheek_raiser_r"),
    nose_wrinkle_upper_lip_raise: Math.max(
      pairMean(openxrWeights, "nose_wrinkler_l", "nose_wrinkler_r"),
      pairMean(openxrWeights, "upper_lip_raiser_l", "upper_lip_raiser_r"),
    ),
    lip_corner_pull: Math.max(
      pairMean(openxrWeights, "lip_corner_puller_l", "lip_corner_puller_r"),
      pairMean(openxrWeights, "dimpler_l", "dimpler_r"),
    ),
    lip_corner_depress: pairMean(openxrWeights, "lip_corner_depressor_l", "lip_corner_depressor_r"),
    lip_press: Math.max(
      pairMean(openxrWeights, "lip_pressor_l", "lip_pressor_r"),
      pairMean(openxrWeights, "lip_tightener_l", "lip_tightener_r"),
      meanOfChannels(openxrWeights, ["lip_suck_lb", "lip_suck_lt", "lip_suck_rb", "lip_suck_rt"]),
    ),
    lip_funnel_pucker: Math.max(
      meanOfChannels(openxrWeights, ["lip_funneler_lb", "lip_funneler_lt", "lip_funneler_rb", "lip_funneler_rt"]),
      pairMean(openxrWeights, "lip_pucker_l", "lip_pucker_r"),
    ),
    jaw_drop: clamp01(openxrWeights.jaw_drop ?? 0),
    lower_lip_depress: pairMean(openxrWeights, "lower_lip_depressor_l", "lower_lip_depressor_r"),
    lip_stretch: pairMean(openxrWeights, "lip_stretcher_l", "lip_stretcher_r"),
    chin_raise: meanOfChannels(openxrWeights, ["chin_raiser_b", "chin_raiser_t"]),
  };
  const out: Partial<Record<GnmCompactWebXrMorphTarget, number>> = {};
  for (const target of GNM_COMPACT_WEBXR_MORPH_TARGETS) {
    const value = folded[target];
    if (value > 0) out[target] = value;
  }
  return out;
}

/**
 * Build one authored regional clinical preset (no PCA fit run). Accepts a canonical name
 * or alias string (emotions and visemes have disjoint name sets, so a bare
 * string is unambiguous), or an explicit `{ kind, name }` input. Unknown
 * names follow the existing mappers: emotions fall back to neutral and
 * visemes to rest, flagged via `usedFallback`.
 */
export function buildGnmClinicalExpressionPreset(
  input: GnmClinicalExpressionPresetInput,
): GnmClinicalExpressionPreset {
  let kind: GnmClinicalStateKind;
  let requestedName: string;
  let canonicalName: string;
  let usedFallback: boolean;
  // `sealed` is only meaningful for visemes; emotions are never sealed presets.
  let sealed = false;

  if (typeof input === "string") {
    requestedName = input;
    const asEmotion = resolveGnmEmotion(input);
    if (!asEmotion.usedFallback) {
      kind = "emotion";
      canonicalName = asEmotion.canonicalEmotion;
      usedFallback = false;
    } else {
      const asViseme = resolveGnmViseme(input);
      if (!asViseme.usedFallback) {
        kind = "viseme";
        canonicalName = asViseme.canonicalViseme;
        sealed = isSealedCanonicalViseme(asViseme.canonicalViseme);
        usedFallback = false;
      } else {
        kind = "emotion";
        canonicalName = asEmotion.canonicalEmotion;
        usedFallback = true;
      }
    }
  } else if (input.kind === "viseme") {
    kind = "viseme";
    requestedName = input.name;
    const asViseme = resolveGnmViseme(input.name);
    canonicalName = asViseme.canonicalViseme;
    sealed = isSealedCanonicalViseme(asViseme.canonicalViseme);
    usedFallback = asViseme.usedFallback;
  } else {
    kind = "emotion";
    requestedName = input.name;
    const asEmotion = resolveGnmEmotion(input.name);
    canonicalName = asEmotion.canonicalEmotion;
    usedFallback = asEmotion.usedFallback;
  }

  const id = `${kind}:${canonicalName}`;
  let gnmWeights: Partial<Record<GnmSemanticLabel, number>>;
  let openxrWeights: Partial<Record<OpenXrChannel, number>>;
  let coverageStatus: GnmCoverageStatus;
  if (kind === "emotion") {
    const base = mapGnmEmotion(requestedName, 1);
    gnmWeights = { ...base.gnmWeights };
    openxrWeights = { ...base.openxrWeights };
    coverageStatus = gnmCoverageForEmotion(canonicalName).status;
  } else {
    const base = mapGnmViseme(requestedName);
    gnmWeights = { ...base.gnmWeights };
    openxrWeights = { ...base.openxrWeights };
    coverageStatus = gnmCoverageForViseme(canonicalName).status;
  }

  // Clinical tongue invariant: zero every tongue-out driver so tongue
  // protrusion past the lower teeth is exactly 0 by construction (the raw
  // `open` viseme row carries tongue_out 0.1 within its jaw-relative cap and
  // `mid`/`open` carry tongue_up/tongue_down; the calibrated preset drops
  // all of them).
  delete gnmWeights.tongue_center;
  delete openxrWeights.tongue_out;
  delete openxrWeights.tongue_left;
  delete openxrWeights.tongue_right;
  delete openxrWeights.tongue_up;
  delete openxrWeights.tongue_down;

  const calibratedRegions = CLINICAL_REGIONAL_CALIBRATION[id];
  const regions: GnmClinicalRegionalWeights = calibratedRegions
    ? { ...calibratedRegions }
    : deriveRegionalWeightsFromOpenXr(openxrWeights);
  const compactWeights = deriveCompactWeights(openxrWeights);
  const previouslyRequiredRegionalPcaFit = coverageStatus === "requires_regional_pca_fit";
  const flaggedNote = CLINICAL_FLAGGED_CALIBRATION_NOTES[id];

  return {
    id,
    kind,
    name: canonicalName,
    canonicalName,
    requestedName,
    usedFallback,
    sealed,
    coverageStatus,
    previouslyRequiredRegionalPcaFit,
    regions,
    gnmWeights,
    openxrWeights,
    compactWeights,
    morphTargetCount: Object.keys(compactWeights).length,
    estimatedLipGapMm: estimateGnmLipGapMm(gnmWeights),
    tongueFrontMm: estimateGnmTongueFrontMm(gnmWeights),
    tongueClearanceMm: estimateGnmTongueClearanceMm(gnmWeights),
    tongueProtrusionMm: estimateGnmTongueProtrusionMm(gnmWeights),
    regionalCalibrationNotes: flaggedNote
      ? [flaggedNote]
      : [
          "Regional weights are the per-region maxima of the authored OpenXR row channels (brow, eye_lid, cheek_nasolabial, mouth_jaw), bounded to [0, 1]; tongue-out drivers are zeroed.",
        ],
    ...evidenceFields(),
  };
}

/**
 * The 14-preset clinical catalog: the 7 canonical emotions followed by the 7
 * canonical visemes (the same order as `gnmExpressionCoverage()` entries).
 */
export const GNM_CLINICAL_EXPRESSION_PRESETS: readonly GnmClinicalExpressionPreset[] = Object.freeze([
  ...CANONICAL_EMOTIONS.map((name) => buildGnmClinicalExpressionPreset({ kind: "emotion", name })),
  ...CANONICAL_VISEMES.map((name) => buildGnmClinicalExpressionPreset({ kind: "viseme", name })),
]);

/** Preset ids of the catalog, in catalog order. */
export const GNM_CLINICAL_EXPRESSION_STATE_IDS: readonly string[] = Object.freeze(
  GNM_CLINICAL_EXPRESSION_PRESETS.map((preset) => preset.id),
);

/** Fresh deep-enough copies of the 14-preset catalog (safe for callers to mutate). */
export function buildGnmClinicalExpressionCatalog(): GnmClinicalExpressionPreset[] {
  return GNM_CLINICAL_EXPRESSION_PRESETS.map((preset) =>
    buildGnmClinicalExpressionPreset({ kind: preset.kind, name: preset.canonicalName }),
  );
}

// ---------------------------------------------------------------------------
// Clinical expression safety validation
// ---------------------------------------------------------------------------

/** Loose candidate shape accepted by the safety validator. */
export interface GnmClinicalExpressionSafetyCandidate {
  id?: string;
  kind?: string;
  name?: string;
  canonicalName?: string;
  canonicalEmotion?: string;
  canonicalViseme?: string;
  sealed?: boolean;
  gnmWeights?: GnmSemanticWeights;
  openxrWeights?: OpenXrWeights;
  regions?: Partial<Record<GnmClinicalFacialRegion, number>>;
  compactWeights?: Partial<Record<string, number>>;
}

export type GnmClinicalExpressionSafetyChecks = {
  weightsInRange: boolean;
  knownNamesOnly: boolean;
  jawWithinCap: boolean;
  tongueWithinJawCap: boolean;
  tongueCenterWithinCap: boolean;
  lipGapWithinLimit: boolean;
  tongueClearanceWithinLimit: boolean;
  tongueProtrusionZero: boolean;
  regionalWeightsBounded: boolean;
  morphBudgetWithinCap: boolean;
};

export type GnmClinicalExpressionSafetyReport = {
  ok: boolean;
  issues: readonly string[];
  checks: GnmClinicalExpressionSafetyChecks;
  id: string | null;
  kind: string | null;
  name: string | null;
  sealed: boolean;
  estimatedLipGapMm: number;
  lipGapLimitMm: number;
  tongueFrontMm: number;
  tongueClearanceMm: number;
  tongueProtrusionMm: number;
  jawDrop: number;
  tongueCenterWeight: number;
  morphTargetCount: number;
  claimScope: typeof GNM_EXPRESSION_CLAIM_SCOPE;
  notEvidenceFor: readonly string[];
};

function isRecordLike(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * Shared sealed detection for the validator and the budget builder: a
 * candidate is sealed when `sealed === true`, or when its canonicalViseme /
 * canonicalName is `rest` or `closed` (viseme-only values), or when its
 * `name` is `rest`/`closed` while kind is `viseme` or canonicalViseme is
 * present. An explicit `sealed: false` never overrides a rest/closed
 * identity.
 */
function candidateIsSealed(candidate: GnmClinicalExpressionSafetyCandidate): boolean {
  if (candidate.sealed === true) return true;
  if (candidate.canonicalViseme === "rest" || candidate.canonicalViseme === "closed") return true;
  if (candidate.canonicalName === "rest" || candidate.canonicalName === "closed") return true;
  const nameCounts = candidate.kind === "viseme" || candidate.canonicalViseme !== undefined;
  return nameCounts && (candidate.name === "rest" || candidate.name === "closed");
}

function validateOneClinicalCandidate(candidate: unknown): GnmClinicalExpressionSafetyReport {
  const issues: string[] = [];
  const checks: GnmClinicalExpressionSafetyChecks = {
    weightsInRange: true,
    knownNamesOnly: true,
    jawWithinCap: true,
    tongueWithinJawCap: true,
    tongueCenterWithinCap: true,
    lipGapWithinLimit: true,
    tongueClearanceWithinLimit: true,
    tongueProtrusionZero: true,
    regionalWeightsBounded: true,
    morphBudgetWithinCap: true,
  };

  if (!isRecordLike(candidate)) {
    issues.push("preset_missing: clinical expression candidate must be an object");
    checks.weightsInRange = false;
    checks.regionalWeightsBounded = false;
    return {
      ok: false,
      issues,
      checks,
      id: null,
      kind: null,
      name: null,
      sealed: false,
      estimatedLipGapMm: 0,
      lipGapLimitMm: GNM_MAX_OPENING_CAP_MM,
      tongueFrontMm: GNM_TONGUE_FRONT_NEUTRAL_MM,
      tongueClearanceMm: -GNM_TONGUE_FRONT_NEUTRAL_MM,
      tongueProtrusionMm: 0,
      jawDrop: 0,
      tongueCenterWeight: 0,
      morphTargetCount: 0,
      ...evidenceFields(),
    };
  }

  const typed = candidate as GnmClinicalExpressionSafetyCandidate;
  // Missing weight records fail closed: a candidate that carries no
  // gnmWeights / openxrWeights at all was never verified. An explicit empty
  // object {} is the valid zero blend (rest) and stays valid.
  const gnmWeightsPresent = isRecordLike(typed.gnmWeights);
  if (!gnmWeightsPresent) {
    checks.weightsInRange = false;
    issues.push(
      "missing_gnm_weights: candidate must provide gnmWeights (an empty object {} is the valid zero blend)",
    );
  }
  const openxrWeightsPresent = isRecordLike(typed.openxrWeights);
  if (!openxrWeightsPresent) {
    checks.weightsInRange = false;
    issues.push(
      "missing_openxr_weights: candidate must provide openxrWeights (an empty object {} is the valid zero blend)",
    );
  }
  const gnmWeights: GnmSemanticWeights = gnmWeightsPresent ? (typed.gnmWeights as GnmSemanticWeights) : {};
  const openxrWeights: OpenXrWeights = openxrWeightsPresent
    ? (typed.openxrWeights as OpenXrWeights)
    : {};
  const knownGnm = new Set<string>(GNM_SEMANTIC_LABELS);
  const knownOpenXr = new Set<string>(OPENXR_CHANNELS);
  const knownMorphs = new Set<string>(GNM_COMPACT_WEBXR_MORPH_TARGETS);

  const checkWeightRecord = (
    label: string,
    record: Readonly<Record<string, number | undefined>>,
    known: ReadonlySet<string>,
  ): void => {
    for (const [name, value] of Object.entries(record)) {
      if (!known.has(name)) {
        checks.knownNamesOnly = false;
        issues.push(`unknown_${label}_name: ${name} is not a known ${label} name`);
      }
      if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
        checks.weightsInRange = false;
        issues.push(`${label}_weight_out_of_range: ${name}=${String(value)} must be a finite number in [0, 1]`);
      }
    }
  };
  checkWeightRecord("gnm", gnmWeights, knownGnm);
  checkWeightRecord("openxr", openxrWeights, knownOpenXr);

  const jawDrop = openxrWeights.jaw_drop ?? 0;
  if (!(jawDrop >= 0 && jawDrop <= GNM_MOUTH_OPEN_CAP)) {
    checks.jawWithinCap = false;
    issues.push(`jaw_drop_over_cap: jaw_drop=${jawDrop} exceeds cap ${GNM_MOUTH_OPEN_CAP}`);
  }

  const tongueLimit = Math.min(GNM_TONGUE_OUT_CAP, clamp01(jawDrop) * GNM_TONGUE_OUT_PER_JAW_DROP);
  for (const channel of ["tongue_out", "tongue_left", "tongue_right"] as const) {
    const value = openxrWeights[channel] ?? 0;
    if (value > tongueLimit + 1e-12) {
      checks.tongueWithinJawCap = false;
      issues.push(
        `tongue_out_over_jaw_cap: ${channel}=${value} exceeds jaw-relative tongue limit ${tongueLimit} (tongue cannot pass closed teeth)`,
      );
    }
  }

  const tongueCenterWeight = gnmWeights.tongue_center ?? 0;
  if (tongueCenterWeight > GNM_TONGUE_CENTER_CAP + 1e-12) {
    checks.tongueCenterWithinCap = false;
    issues.push(
      `tongue_center_over_cap: tongue_center=${tongueCenterWeight} exceeds cap ${GNM_TONGUE_CENTER_CAP}`,
    );
  }

  const canonicalViseme = typed.canonicalViseme;
  const sealed = candidateIsSealed(typed);
  const estimatedLipGapMm = estimateGnmLipGapMm(gnmWeights);
  const lipGapLimitMm = sealed ? GNM_CLINICAL_CLOSED_REST_LIP_GAP_MAX_MM : GNM_MAX_OPENING_CAP_MM;
  if (estimatedLipGapMm > lipGapLimitMm + 1e-9) {
    checks.lipGapWithinLimit = false;
    issues.push(
      sealed
        ? `sealed_lip_gap_over_limit: estimated lip gap ${estimatedLipGapMm} mm exceeds closed/rest limit ${lipGapLimitMm} mm`
        : `lip_gap_over_limit: estimated lip gap ${estimatedLipGapMm} mm exceeds opening cap ${lipGapLimitMm} mm`,
    );
  }

  // Sealed frames part no lips on the OpenXR side either: every lip-parting
  // channel must be exactly 0, not merely small enough for the semantic gap.
  if (sealed) {
    for (const channel of GNM_LIP_PARTING_OPENXR_CHANNELS) {
      const value = openxrWeights[channel] ?? 0;
      if (value > 1e-12) {
        checks.lipGapWithinLimit = false;
        issues.push(
          `sealed_openxr_lip_parting: openxrWeights.${channel}=${value} must be 0 on sealed candidates`,
        );
      }
    }
  }

  const tongueFrontMm = estimateGnmTongueFrontMm(gnmWeights);
  const tongueClearanceMm = -tongueFrontMm;
  const tongueProtrusionMm = Math.max(0, tongueFrontMm);
  if (tongueClearanceMm < GNM_CLINICAL_TONGUE_CLEARANCE_MIN_MM - 1e-9) {
    checks.tongueClearanceWithinLimit = false;
    issues.push(
      `tongue_clearance_below_minimum: tongue clearance ${tongueClearanceMm} mm behind lower teeth is below minimum ${GNM_CLINICAL_TONGUE_CLEARANCE_MIN_MM} mm`,
    );
  }
  if (tongueProtrusionMm > 1e-9) {
    checks.tongueProtrusionZero = false;
    issues.push(
      `tongue_protrusion_past_lower_teeth: tongue protrudes ${tongueProtrusionMm} mm past the lower teeth (must be 0)`,
    );
  }
  // Clinical requirement is zero protrusion on every tongue driver, not
  // merely within a jaw-relative cap (so the raw `open` row with
  // tongue_out 0.1 fails here while the catalog preset, which zeroes it,
  // passes).
  for (const channel of ["tongue_out", "tongue_left", "tongue_right", "tongue_up", "tongue_down"] as const) {
    const value = openxrWeights[channel] ?? 0;
    if (value > 1e-12) {
      checks.tongueProtrusionZero = false;
      issues.push(
        `tongue_protrusion_past_lower_teeth: openxrWeights.${channel}=${value} must be 0 (clinical tongue protrusion must be zero)`,
      );
    }
  }

  const explicitRegions = typed.regions;
  if (explicitRegions !== undefined) {
    for (const region of GNM_CLINICAL_FACIAL_REGIONS) {
      const value = explicitRegions[region];
      if (value === undefined) {
        checks.regionalWeightsBounded = false;
        issues.push(`regional_weight_missing: region ${region} has no bounded regional weight`);
      } else if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
        checks.regionalWeightsBounded = false;
        issues.push(`regional_weight_out_of_range: region ${region}=${String(value)} must be a finite number in [0, 1]`);
      }
    }
    for (const region of Object.keys(explicitRegions)) {
      if (!(GNM_CLINICAL_FACIAL_REGIONS as readonly string[]).includes(region)) {
        checks.regionalWeightsBounded = false;
        issues.push(`regional_weight_unknown_region: ${region} is not a clinical facial region`);
      }
    }
  } else {
    // No explicit regions: validate the derived per-region maxima instead
    // (bounded whenever the OpenXR weights themselves are in range).
    const derived = deriveRegionalWeightsFromOpenXr(openxrWeights);
    for (const region of GNM_CLINICAL_FACIAL_REGIONS) {
      const value = derived[region];
      if (!Number.isFinite(value) || value < 0 || value > 1) {
        checks.regionalWeightsBounded = false;
        issues.push(`regional_weight_out_of_range: derived region ${region}=${value} is not bounded in [0, 1]`);
      }
    }
  }

  let morphTargetCount = 0;
  if (typed.compactWeights !== undefined) {
    for (const [name, value] of Object.entries(typed.compactWeights)) {
      if (!knownMorphs.has(name)) {
        checks.knownNamesOnly = false;
        issues.push(`unknown_compact_morph_name: ${name} is not one of the ${GNM_COMPACT_WEBXR_MAX_RUNTIME_MORPH_TARGETS} compact WebXR morph targets`);
      }
      if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
        checks.weightsInRange = false;
        issues.push(`compact_weight_out_of_range: ${name}=${String(value)} must be a finite number in [0, 1]`);
      } else if (value > 0) {
        morphTargetCount += 1;
      }
    }
    if (morphTargetCount > GNM_COMPACT_WEBXR_MAX_RUNTIME_MORPH_TARGETS) {
      checks.morphBudgetWithinCap = false;
      issues.push(
        `morph_budget_over_cap: ${morphTargetCount} runtime morph targets exceeds cap ${GNM_COMPACT_WEBXR_MAX_RUNTIME_MORPH_TARGETS}`,
      );
    }
    // compactWeights is what the runtime rig would actually drive, so the
    // jaw cap applies there too, not only to openxrWeights.
    const compactJawDrop = typed.compactWeights["jaw_drop"] ?? 0;
    if (compactJawDrop > GNM_MOUTH_OPEN_CAP + 1e-12) {
      checks.jawWithinCap = false;
      issues.push(
        `jaw_drop_over_cap: compactWeights.jaw_drop=${compactJawDrop} exceeds cap ${GNM_MOUTH_OPEN_CAP}`,
      );
    }
    // Sealed frames: the runtime-driven compact lip/jaw channels must be 0.
    if (sealed) {
      for (const target of [
        "jaw_drop",
        "lower_lip_depress",
        "lip_stretch",
        "lip_funnel_pucker",
        "nose_wrinkle_upper_lip_raise",
      ] as const) {
        const value = typed.compactWeights[target] ?? 0;
        if (value > 1e-12) {
          checks.lipGapWithinLimit = false;
          issues.push(
            `sealed_compact_lip_parting: compactWeights.${target}=${value} must be 0 on sealed candidates`,
          );
        }
      }
    }
  }

  const ok =
    checks.weightsInRange &&
    checks.knownNamesOnly &&
    checks.jawWithinCap &&
    checks.tongueWithinJawCap &&
    checks.tongueCenterWithinCap &&
    checks.lipGapWithinLimit &&
    checks.tongueClearanceWithinLimit &&
    checks.tongueProtrusionZero &&
    checks.regionalWeightsBounded &&
    checks.morphBudgetWithinCap;

  return {
    ok,
    issues,
    checks,
    id: typed.id ?? null,
    kind: typed.kind ?? null,
    name: typed.name ?? typed.canonicalName ?? typed.canonicalEmotion ?? canonicalViseme ?? null,
    sealed,
    estimatedLipGapMm,
    lipGapLimitMm,
    tongueFrontMm,
    tongueClearanceMm,
    tongueProtrusionMm,
    jawDrop,
    tongueCenterWeight,
    morphTargetCount,
    ...evidenceFields(),
  };
}

/**
 * Validate one clinical expression preset (or an array of them) against the
 * anatomical safety invariants: gnmWeights and openxrWeights must both be
 * present ({} is the valid zero blend), bounded known weights, jaw cap on
 * both openxrWeights and the runtime-driven compactWeights, jaw-relative
 * tongue limits, tongue_center cap, sealed lip gap <= 0.5 mm (closed/rest
 * only; <= 16 mm opening cap otherwise) with every lip-parting OpenXR
 * channel and the compact jaw/lip channels at 0 on sealed candidates,
 * estimated tongue clearance >= 5.5 mm behind the lower teeth with zero
 * protrusion past them on every tongue driver, bounded regional weights
 * for brow/eye_lid/cheek_nasolabial/mouth_jaw, and the 16-morph compact cap.
 * Never throws on malformed input; failures are reported in `issues`.
 */
export function validateClinicalExpressionSafety(
  input: GnmClinicalExpressionSafetyCandidate | readonly GnmClinicalExpressionSafetyCandidate[] | null | undefined,
): GnmClinicalExpressionSafetyReport {
  if (Array.isArray(input)) {
    const reports = input.map((candidate) => validateOneClinicalCandidate(candidate));
    const issues = reports.flatMap((report, index) => {
      const prefix = report.id ?? `preset[${index}]`;
      return report.issues.map((issue) => `${prefix}: ${issue}`);
    });
    if (reports.length === 0) {
      issues.push("no_candidates: candidate array is empty, so nothing was verified");
    }
    const ok = reports.length > 0 && reports.every((report) => report.ok);
    const checks: GnmClinicalExpressionSafetyChecks = {
      weightsInRange: reports.length > 0 && reports.every((report) => report.checks.weightsInRange),
      knownNamesOnly: reports.every((report) => report.checks.knownNamesOnly),
      jawWithinCap: reports.every((report) => report.checks.jawWithinCap),
      tongueWithinJawCap: reports.every((report) => report.checks.tongueWithinJawCap),
      tongueCenterWithinCap: reports.every((report) => report.checks.tongueCenterWithinCap),
      lipGapWithinLimit: reports.every((report) => report.checks.lipGapWithinLimit),
      tongueClearanceWithinLimit: reports.every((report) => report.checks.tongueClearanceWithinLimit),
      tongueProtrusionZero: reports.every((report) => report.checks.tongueProtrusionZero),
      regionalWeightsBounded: reports.every((report) => report.checks.regionalWeightsBounded),
      morphBudgetWithinCap: reports.every((report) => report.checks.morphBudgetWithinCap),
    };
    const first = reports[0];
    return {
      ok,
      issues,
      checks,
      id: first?.id ?? null,
      kind: first?.kind ?? null,
      name: first?.name ?? null,
      sealed: reports.length > 0 && reports.every((report) => report.sealed),
      estimatedLipGapMm: Math.max(0, ...reports.map((report) => report.estimatedLipGapMm)),
      lipGapLimitMm: GNM_MAX_OPENING_CAP_MM,
      tongueFrontMm: Math.max(GNM_TONGUE_FRONT_NEUTRAL_MM, ...reports.map((report) => report.tongueFrontMm)),
      tongueClearanceMm: Math.min(
        -GNM_TONGUE_FRONT_NEUTRAL_MM,
        ...reports.map((report) => report.tongueClearanceMm),
      ),
      tongueProtrusionMm: Math.max(0, ...reports.map((report) => report.tongueProtrusionMm)),
      jawDrop: Math.max(0, ...reports.map((report) => report.jawDrop)),
      tongueCenterWeight: Math.max(0, ...reports.map((report) => report.tongueCenterWeight)),
      morphTargetCount: reports.reduce((total, report) => total + report.morphTargetCount, 0),
      ...evidenceFields(),
    };
  }
  return validateOneClinicalCandidate(input);
}

// ---------------------------------------------------------------------------
// Compact WebXR morph budget
// ---------------------------------------------------------------------------

export type GnmCompactWebXrMorphBudgetInput = {
  presets?: readonly GnmClinicalExpressionSafetyCandidate[];
  morphTargets?: readonly string[];
  extraMorphTargets?: readonly string[];
  bytesPerMorphDelta?: number;
  maxRuntimeMorphTargets?: number;
};

export type GnmCompactWebXrMorphBudget = {
  ok: boolean;
  checks: {
    hasContent: boolean;
    morphCountWithinCap: boolean;
    estimatedSizeWithin52MorphReference: boolean;
    estimatedSizeWithin383PcaReference: boolean;
    closedRestLipGapWithinLimit: boolean;
    tongueClearanceWithinLimit: boolean;
    allPresetsSafe: boolean;
  };
  morphTargetCount: number;
  maxRuntimeMorphTargets: number;
  morphTargets: readonly string[];
  bytesPerMorphDelta: number;
  estimatedMorphDeltaBytes: number;
  estimatedMorphDeltaMb: number;
  reference52MorphMb: number;
  reference383PcaMb: number;
  fractionOf52MorphReference: number;
  fractionOf383PcaReference: number;
  closedRestLipGapMm: number;
  tongueClearanceMm: number;
  presetCount: number;
  presetIds: readonly string[];
  claimScope: typeof GNM_EXPRESSION_CLAIM_SCOPE;
  notEvidenceFor: readonly string[];
};

function candidateLipGapMm(candidate: GnmClinicalExpressionSafetyCandidate): number {
  return estimateGnmLipGapMm(candidate.gnmWeights ?? {});
}

function candidateTongueClearanceMm(candidate: GnmClinicalExpressionSafetyCandidate): number {
  return estimateGnmTongueClearanceMm(candidate.gnmWeights ?? {});
}

/**
 * Build the compact WebXR morph budget for a preset set (default: the full
 * 14-preset catalog). Counts the union of compact morph targets actually
 * used, estimates GLB morph-delta size from the per-morph anchor bytes, and
 * verifies: there is content to verify (`hasContent`), <= 16 runtime morph
 * targets (a caller may only lower `maxRuntimeMorphTargets`, never raise it
 * past 16), estimated size well under both the 11.12 MB (52-morph) and
 * 81.91 MB (383-PCA) references, closed/rest estimated lip gap <= 0.5 mm,
 * estimated tongue clearance >= 5.5 mm behind the lower teeth, and every
 * preset passing `validateClinicalExpressionSafety`. Over-budget input is
 * reported (`ok: false`), never thrown. `{ presets: [] }` with no morph
 * targets verifies nothing and fails `hasContent`; a morph-targets-only
 * call (`presets: []` plus `morphTargets`) stays allowed. The catalog
 * default applies only when neither presets nor morph targets are supplied.
 */
export function buildCompactWebXrMorphBudget(
  input?: readonly GnmClinicalExpressionSafetyCandidate[] | GnmCompactWebXrMorphBudgetInput,
): GnmCompactWebXrMorphBudget {
  let presets: readonly GnmClinicalExpressionSafetyCandidate[] | undefined;
  let morphTargets: readonly string[] | undefined;
  let extraMorphTargets: readonly string[] | undefined;
  let bytesPerMorphDelta: number = GNM_COMPACT_WEBXR_BYTES_PER_MORPH_DELTA;
  let maxRuntimeMorphTargets: number = GNM_COMPACT_WEBXR_MAX_RUNTIME_MORPH_TARGETS;

  if (Array.isArray(input)) {
    presets = input;
  } else if (input !== undefined) {
    const options = input as GnmCompactWebXrMorphBudgetInput;
    presets = options.presets;
    morphTargets = options.morphTargets;
    extraMorphTargets = options.extraMorphTargets;
    if (
      options.bytesPerMorphDelta !== undefined &&
      Number.isFinite(options.bytesPerMorphDelta) &&
      options.bytesPerMorphDelta > 0
    ) {
      bytesPerMorphDelta = Math.round(options.bytesPerMorphDelta);
    }
    if (
      options.maxRuntimeMorphTargets !== undefined &&
      Number.isFinite(options.maxRuntimeMorphTargets) &&
      options.maxRuntimeMorphTargets >= 0
    ) {
      // A caller may only lower the cap, never raise it past 16.
      maxRuntimeMorphTargets = Math.min(
        GNM_COMPACT_WEBXR_MAX_RUNTIME_MORPH_TARGETS,
        Math.floor(options.maxRuntimeMorphTargets),
      );
    }
  }

  if (presets === undefined && morphTargets === undefined && extraMorphTargets === undefined) {
    presets = GNM_CLINICAL_EXPRESSION_PRESETS;
  }
  const effectivePresets: readonly GnmClinicalExpressionSafetyCandidate[] = presets ?? [];

  const usedMorphs = new Set<string>();
  for (const preset of effectivePresets) {
    for (const [name, value] of Object.entries(preset.compactWeights ?? {})) {
      if (typeof value === "number" && value > 0) usedMorphs.add(name);
    }
  }
  for (const name of morphTargets ?? []) usedMorphs.add(name);
  for (const name of extraMorphTargets ?? []) usedMorphs.add(name);

  // Canonical compact-target order first; unknown extras keep encounter order.
  const orderedMorphs: string[] = [];
  for (const target of GNM_COMPACT_WEBXR_MORPH_TARGETS) {
    if (usedMorphs.has(target)) orderedMorphs.push(target);
  }
  for (const target of usedMorphs) {
    if (!orderedMorphs.includes(target)) orderedMorphs.push(target);
  }

  const morphTargetCount = orderedMorphs.length;
  const estimatedMorphDeltaBytes = morphTargetCount * bytesPerMorphDelta;
  const estimatedMorphDeltaMb = estimatedMorphDeltaBytes / 1_000_000;

  const sealedPresets = effectivePresets.filter(candidateIsSealed);
  const closedRestLipGapMm =
    sealedPresets.length > 0 ? Math.max(...sealedPresets.map(candidateLipGapMm)) : 0;
  const tongueClearanceMm =
    effectivePresets.length > 0
      ? Math.min(...effectivePresets.map(candidateTongueClearanceMm))
      : -GNM_TONGUE_FRONT_NEUTRAL_MM;
  const allPresetsSafe = effectivePresets.every(
    (preset) => validateOneClinicalCandidate(preset).ok,
  );

  const hasContent = effectivePresets.length > 0 || orderedMorphs.length > 0;
  const checks: GnmCompactWebXrMorphBudget["checks"] = {
    hasContent,
    morphCountWithinCap: morphTargetCount <= maxRuntimeMorphTargets,
    estimatedSizeWithin52MorphReference: estimatedMorphDeltaMb < GNM_COMPACT_WEBXR_REFERENCE_52_MORPH_MB,
    estimatedSizeWithin383PcaReference: estimatedMorphDeltaMb < GNM_COMPACT_WEBXR_REFERENCE_383_PCA_MB,
    closedRestLipGapWithinLimit: closedRestLipGapMm <= GNM_CLINICAL_CLOSED_REST_LIP_GAP_MAX_MM + 1e-9,
    tongueClearanceWithinLimit: tongueClearanceMm >= GNM_CLINICAL_TONGUE_CLEARANCE_MIN_MM - 1e-9,
    allPresetsSafe,
  };
  const ok =
    checks.hasContent &&
    checks.morphCountWithinCap &&
    checks.estimatedSizeWithin52MorphReference &&
    checks.estimatedSizeWithin383PcaReference &&
    checks.closedRestLipGapWithinLimit &&
    checks.tongueClearanceWithinLimit &&
    checks.allPresetsSafe;

  return {
    ok,
    checks,
    morphTargetCount,
    maxRuntimeMorphTargets,
    morphTargets: orderedMorphs,
    bytesPerMorphDelta,
    estimatedMorphDeltaBytes,
    estimatedMorphDeltaMb,
    reference52MorphMb: GNM_COMPACT_WEBXR_REFERENCE_52_MORPH_MB,
    reference383PcaMb: GNM_COMPACT_WEBXR_REFERENCE_383_PCA_MB,
    fractionOf52MorphReference: estimatedMorphDeltaMb / GNM_COMPACT_WEBXR_REFERENCE_52_MORPH_MB,
    fractionOf383PcaReference: estimatedMorphDeltaMb / GNM_COMPACT_WEBXR_REFERENCE_383_PCA_MB,
    closedRestLipGapMm,
    tongueClearanceMm,
    presetCount: effectivePresets.length,
    presetIds: effectivePresets.map((preset) => preset.id ?? preset.name ?? preset.canonicalName ?? ""),
    ...evidenceFields(),
  };
}


