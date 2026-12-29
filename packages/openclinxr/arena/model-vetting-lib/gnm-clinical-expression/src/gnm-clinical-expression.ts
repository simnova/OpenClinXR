import {
  CANONICAL_EMOTIONS,
  CANONICAL_VISEMES,
  clamp01,
  estimateGnmLipGapMm,
  evidenceFields,
  type GNM_EXPRESSION_CLAIM_SCOPE,
  GNM_LIP_PARTING_OPENXR_CHANNELS,
  GNM_MAX_OPENING_CAP_MM,
  GNM_MOUTH_OPEN_CAP,
  GNM_SEMANTIC_LABELS,
  GNM_TONGUE_CENTER_CAP,
  GNM_TONGUE_OUT_CAP,
  GNM_TONGUE_OUT_PER_JAW_DROP,
  gnmCoverageForEmotion,
  gnmCoverageForViseme,
  isSealedCanonicalViseme,
  mapGnmEmotion,
  mapGnmViseme,
  OPENXR_CHANNELS,
  resolveGnmEmotion,
  resolveGnmViseme,
  type GnmCanonicalEmotion,
  type GnmCanonicalViseme,
  type GnmCoverageStatus,
  type GnmSemanticLabel,
  type GnmSemanticWeights,
  type OpenXrChannel,
  type OpenXrWeights,
} from "@model-vetting-lib/gnm-expression-map";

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


