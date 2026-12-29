import { describe, expect, it } from "vitest";
import {
  blendGnmSpeechEmotion,
  CANONICAL_EMOTIONS,
  CANONICAL_VISEMES,
  estimateGnmLipGapMm,
  GNM_HEAD_PCA_REGION_DIMS,
  GNM_LIP_GAP_MM,
  GNM_LIP_PARTING_OPENXR_CHANNELS,
  GNM_LIP_PARTING_SEMANTIC_LABELS,
  GNM_MAX_OPENING_CAP_MM,
  GNM_MOUTH_OPEN_CAP,
  GNM_SEMANTIC_LABELS,
  GNM_TONGUE_CENTER_CAP,
  GNM_TONGUE_OUT_CAP,
  GNM_TONGUE_OUT_PER_JAW_DROP,
  gnmCoverageForEmotion,
  gnmCoverageForViseme,
  gnmExpressionCoverage,
  interpolateGnmEmotionExpression,
  mapGnmEmotion,
  mapGnmViseme,
  OPENXR_CHANNELS,
  resolveGnmEmotion,
  resolveGnmViseme,
  type GnmCanonicalEmotion,
  type OpenXrChannel,
} from "@model-vetting-lib/gnm-expression-map";
import {
  buildCompactWebXrMorphBudget,
  buildGnmClinicalExpressionCatalog,
  buildGnmClinicalExpressionPreset,
  GNM_CLINICAL_CLOSED_REST_LIP_GAP_MAX_MM,
  GNM_CLINICAL_EXPRESSION_PRESETS,
  GNM_CLINICAL_EXPRESSION_STATE_IDS,
  GNM_CLINICAL_FACIAL_REGIONS,
  GNM_CLINICAL_TONGUE_CLEARANCE_MIN_MM,
  GNM_COMPACT_WEBXR_BYTES_PER_MORPH_DELTA,
  GNM_COMPACT_WEBXR_MAX_RUNTIME_MORPH_TARGETS,
  GNM_COMPACT_WEBXR_MORPH_TARGETS,
  GNM_COMPACT_WEBXR_REFERENCE_383_PCA_MB,
  GNM_COMPACT_WEBXR_REFERENCE_52_MORPH_MB,
  GNM_PREVIOUSLY_REQUIRES_REGIONAL_PCA_FIT_IDS,
  GNM_TONGUE_FRONT_AT_TONGUE_CENTER_1_MM,
  GNM_TONGUE_FRONT_NEUTRAL_MM,
  estimateGnmTongueClearanceMm,
  estimateGnmTongueFrontMm,
  estimateGnmTongueProtrusionMm,
  validateClinicalExpressionSafety,
  type GnmClinicalExpressionPreset,
} from "@model-vetting-lib/gnm-clinical-expression";

/** The 17 viseme tokens under test (same inputs the exported token list carried). */
const VISEME_TOKENS = [
  "rest", "sil", "closed", "PP", "teeth", "SS", "FV", "rounded", "OU",
  "wide", "E", "IH", "mid", "L", "open", "AA", "OH",
] as const;

const KNOWN_GNM = new Set<string>(GNM_SEMANTIC_LABELS);
const KNOWN_OPENXR = new Set<string>(OPENXR_CHANNELS);
const INTENSITIES = [0, 0.5, 1] as const;

function sortedEntries(weights: Readonly<Record<string, number | undefined>>): [string, number][] {
  return Object.entries(weights)
    .filter((entry): entry is [string, number] => entry[1] !== undefined)
    .sort((left, right) => left[0].localeCompare(right[0]));
}

function expressionKey(result: {
  gnmWeights: Readonly<Record<string, number | undefined>>;
  openxrWeights: Readonly<Record<string, number | undefined>>;
}): string {
  return JSON.stringify({
    gnm: sortedEntries(result.gnmWeights),
    openxr: sortedEntries(result.openxrWeights),
  });
}

function expectWeightsInRange(weights: Readonly<Record<string, number | undefined>>, known: Set<string>): void {
  for (const [name, value] of Object.entries(weights)) {
    expect(known.has(name), `unknown weight name ${name}`).toBe(true);
    expect(value).toBeTypeOf("number");
    expect(Number.isFinite(value)).toBe(true);
    expect(value ?? -1).toBeGreaterThanOrEqual(0);
    expect(value ?? 2).toBeLessThanOrEqual(1);
  }
}

function leftRightPairs(): [OpenXrChannel, OpenXrChannel][] {
  const pairs: [OpenXrChannel, OpenXrChannel][] = [];
  for (const channel of OPENXR_CHANNELS) {
    if (channel.endsWith("_lb")) {
      pairs.push([channel, channel.replace(/_lb$/u, "_rb") as OpenXrChannel]);
    } else if (channel.endsWith("_lt")) {
      pairs.push([channel, channel.replace(/_lt$/u, "_rt") as OpenXrChannel]);
    } else if (channel.endsWith("_l")) {
      pairs.push([channel, `${channel.slice(0, -1)}r` as OpenXrChannel]);
    }
  }
  return pairs;
}

describe("inventories", () => {
  it("exports exactly the 20 GNM labels and 68 OpenXR channels, unique and in order", () => {
    expect(GNM_SEMANTIC_LABELS).toHaveLength(20);
    expect(new Set(GNM_SEMANTIC_LABELS).size).toBe(20);
    expect(GNM_SEMANTIC_LABELS[0]).toBe("surprise");
    expect(GNM_SEMANTIC_LABELS[19]).toBe("tongue_center");
    expect(OPENXR_CHANNELS).toHaveLength(68);
    expect(new Set(OPENXR_CHANNELS).size).toBe(68);
    expect(OPENXR_CHANNELS[0]).toBe("brow_lowerer_l");
    expect(OPENXR_CHANNELS[67]).toBe("tongue_down");
    expect(CANONICAL_EMOTIONS).toHaveLength(7);
    expect(CANONICAL_VISEMES).toHaveLength(7);
  });

  it("quotes the repo jaw cap and PCA region dimensions summing to 383", () => {
    expect(GNM_MOUTH_OPEN_CAP).toBe(0.3);
    expect(GNM_MOUTH_OPEN_CAP).toBeLessThanOrEqual(0.3);
    const dims = GNM_HEAD_PCA_REGION_DIMS;
    expect(dims.left_eye_region).toBe(100);
    expect(dims.right_eye_region).toBe(100);
    expect(dims.lower_face_region).toBe(150);
    expect(dims.tongue_mean).toBe(1);
    expect(dims.tongue_pca).toBe(31);
    expect(dims.pupils).toBe(1);
    expect(
      dims.left_eye_region +
        dims.right_eye_region +
        dims.lower_face_region +
        dims.tongue_mean +
        dims.tongue_pca +
        dims.pupils,
    ).toBe(383);
    expect(dims.total).toBe(383);
  });
});

describe("emotion x viseme x intensity table (range, names, caps)", () => {
  it.each(CANONICAL_EMOTIONS.flatMap((emotion) =>
    CANONICAL_VISEMES.flatMap((viseme) => INTENSITIES.map((intensity) => ({ emotion, viseme, intensity }))),
  ))("combined $emotion + $viseme at intensity $intensity respects range and caps", (row) => {
    const result = blendGnmSpeechEmotion({
      emotion: row.emotion,
      intensity: row.intensity,
      viseme: row.viseme,
    });
    expectWeightsInRange(result.gnmWeights, KNOWN_GNM);
    expectWeightsInRange(result.openxrWeights, KNOWN_OPENXR);
    const jawDrop = result.openxrWeights.jaw_drop ?? 0;
    expect(jawDrop).toBeLessThanOrEqual(GNM_MOUTH_OPEN_CAP);
    const tongueOut = result.openxrWeights.tongue_out ?? 0;
    expect(tongueOut).toBeLessThanOrEqual(GNM_TONGUE_OUT_CAP);
    // Tongue cannot pass through closed teeth: limited by surviving jaw opening.
    expect(tongueOut).toBeLessThanOrEqual(jawDrop * GNM_TONGUE_OUT_PER_JAW_DROP + 1e-12);
    // Antagonists cannot both sit at full strength after caps.
    const pressor = Math.max(
      result.openxrWeights.lip_pressor_l ?? 0,
      result.openxrWeights.lip_pressor_r ?? 0,
    );
    expect(pressor > 0.75 && jawDrop > 0.75).toBe(false);
    expect(result.claimScope).toBe("authored_gnm_expression_mapping");
    expect(result.notEvidenceFor).toContain("validated affect recognition");
    expect(result.notEvidenceFor).toContain("clinical scoring");
    expect(result.notEvidenceFor).toContain("production facial animation quality");
  });

  it("emotion-only and viseme-only mappings also stay in range with known names", () => {
    for (const emotion of CANONICAL_EMOTIONS) {
      for (const intensity of INTENSITIES) {
        const mapped = mapGnmEmotion(emotion, intensity);
        expectWeightsInRange(mapped.gnmWeights, KNOWN_GNM);
        expectWeightsInRange(mapped.openxrWeights, KNOWN_OPENXR);
        expect(mapped.openxrWeights.jaw_drop ?? 0).toBeLessThanOrEqual(GNM_MOUTH_OPEN_CAP);
      }
    }
    for (const viseme of CANONICAL_VISEMES) {
      const mappedViseme = mapGnmViseme(viseme);
      expectWeightsInRange(mappedViseme.gnmWeights, KNOWN_GNM);
      expectWeightsInRange(mappedViseme.openxrWeights, KNOWN_OPENXR);
      expect(mappedViseme.openxrWeights.jaw_drop ?? 0).toBeLessThanOrEqual(GNM_MOUTH_OPEN_CAP);
    }
  });

  it("intensity 0 produces the zero expression for every emotion", () => {
    for (const emotion of CANONICAL_EMOTIONS) {
      const mapped = mapGnmEmotion(emotion, 0);
      expect(Object.keys(mapped.gnmWeights)).toHaveLength(0);
      expect(Object.keys(mapped.openxrWeights)).toHaveLength(0);
    }
  });
});

describe("closed-viseme seal wins over emotion (both outputs)", () => {
  it("COUNTERWEIGHT: the un-sealed emotions alone DO part the lips and exceed the sealed budget", () => {
    const surprised = mapGnmEmotion("surprised", 1);
    expect(surprised.gnmWeights.surprise ?? 0).toBeGreaterThan(0);
    expect(surprised.openxrWeights.jaw_drop ?? 0).toBeGreaterThan(0);
    // Positive control: un-sealed, the emotion alone blows the 0.66 mm budget.
    expect(estimateGnmLipGapMm(surprised.gnmWeights)).toBeGreaterThan(0.66);

    const happy = mapGnmEmotion("happy", 1);
    expect(happy.gnmWeights.happy ?? 0).toBeGreaterThan(0);
    expect(happy.gnmWeights.smile_wide ?? 0).toBeGreaterThan(0);
    expect(happy.openxrWeights.lip_corner_puller_l ?? 0).toBeGreaterThan(0);
    expect(estimateGnmLipGapMm(happy.gnmWeights)).toBeGreaterThan(0.66);

    const pain = mapGnmEmotion("pain", 1);
    expect(pain.gnmWeights.snarl ?? 0).toBeGreaterThan(0);
    expect(pain.openxrWeights.upper_lip_raiser_l ?? 0).toBeGreaterThan(0);
    expect(pain.openxrWeights.nose_wrinkler_l ?? 0).toBeGreaterThan(0);
    expect(estimateGnmLipGapMm(pain.gnmWeights)).toBeGreaterThan(0.66);
  });

  it.each([...CANONICAL_EMOTIONS])(
    "seal holds for %s at intensity 1 with closed and rest (and aliases sil/PP)",
    (emotion: GnmCanonicalEmotion) => {
      for (const viseme of ["closed", "rest", "PP", "sil"] as const) {
        const combined = blendGnmSpeechEmotion({ emotion, intensity: 1, viseme });
        expect(combined.sealed).toBe(true);
        expect(combined.openxrWeights.jaw_drop ?? 0).toBe(0);
        for (const channel of GNM_LIP_PARTING_OPENXR_CHANNELS) {
          expect(combined.openxrWeights[channel] ?? 0, channel).toBe(0);
        }
        for (const label of GNM_LIP_PARTING_SEMANTIC_LABELS) {
          expect(combined.gnmWeights[label] ?? 0, label).toBe(0);
        }
        // Sealed semantics keep only squint/compress_face, scaled to budget:
        // sealing removes lip-moving labels (neutral is already sealed),
        // it never adds lips_roll_in/suck/etc. (all measure positive gaps).
        for (const label of GNM_SEMANTIC_LABELS) {
          if (label !== "squint" && label !== "compress_face") {
            expect(combined.gnmWeights[label] ?? 0, label).toBe(0);
          }
        }
        expect(estimateGnmLipGapMm(combined.gnmWeights)).toBeLessThanOrEqual(0.66);
        expect(estimateGnmLipGapMm(combined.gnmWeights)).toBeLessThanOrEqual(
          0.4 + 1e-9,
        );
        // Only closed/PP gets the active-press OpenXR floors; rest/sil has none.
        if (viseme === "closed" || viseme === "PP") {
          expect(combined.openxrWeights.lip_pressor_l ?? 0).toBeGreaterThanOrEqual(0.8);
          expect(combined.openxrWeights.lip_pressor_r ?? 0).toBeGreaterThanOrEqual(0.8);
          expect(combined.openxrWeights.lips_toward ?? 0).toBeGreaterThanOrEqual(0.8);
        }
      }
    },
  );

  it("rest/sil is a relaxed closed mouth: near-zero weights, no lip_pressor floor", () => {
    for (const viseme of ["rest", "sil"] as const) {
      const mapped = mapGnmViseme(viseme);
      expect(Object.keys(mapped.gnmWeights)).toHaveLength(0);
      expect(Object.keys(mapped.openxrWeights)).toHaveLength(0);
      const neutralRest = blendGnmSpeechEmotion({ emotion: "neutral", intensity: 1, viseme });
      expect(Object.keys(neutralRest.gnmWeights)).toHaveLength(0);
      expect(Object.keys(neutralRest.openxrWeights)).toHaveLength(0);
    }
  });

  it("closed-lip smile survives sealing: happy corner puller/dimpler kept, capped moderate", () => {
    expect(GNM_LIP_PARTING_OPENXR_CHANNELS).not.toContain("lip_corner_puller_l");
    expect(GNM_LIP_PARTING_OPENXR_CHANNELS).not.toContain("dimpler_l");
    for (const viseme of ["rest", "closed", "sil", "PP"] as const) {
      const combined = blendGnmSpeechEmotion({ emotion: "happy", intensity: 1, viseme });
      const puller = combined.openxrWeights.lip_corner_puller_l ?? 0;
      expect(puller).toBeGreaterThan(0);
      expect(puller).toBeLessThanOrEqual(0.5);
      expect(combined.openxrWeights.lip_corner_puller_r ?? 0).toBe(puller);
      const dimpler = combined.openxrWeights.dimpler_l ?? 0;
      expect(dimpler).toBeGreaterThan(0);
      expect(dimpler).toBeLessThanOrEqual(0.5);
      // Semantic smile labels part the lips, so sealed GNM suppresses them;
      // the OpenXR smile above is what still reads as happy.
      expect(combined.gnmWeights.happy ?? 0).toBe(0);
      expect(combined.gnmWeights.smile_wide ?? 0).toBe(0);
    }
  });

  it("seal keeps non-lip emotion channels: pain brow/eye closure and surprised brow survive closed", () => {
    const painClosed = blendGnmSpeechEmotion({ emotion: "pain", intensity: 1, viseme: "closed" });
    expect(painClosed.openxrWeights.brow_lowerer_l ?? 0).toBeGreaterThan(0.5);
    expect(painClosed.openxrWeights.cheek_raiser_l ?? 0).toBeGreaterThan(0.5);
    expect(painClosed.openxrWeights.eyes_closed_l ?? 0).toBeGreaterThan(0);
    expect(painClosed.openxrWeights.nose_wrinkler_l ?? 0).toBeGreaterThan(0);
    // Upper-lip raising parts the lips, so the seal suppresses it even for pain.
    expect(painClosed.openxrWeights.upper_lip_raiser_l ?? 0).toBe(0);

    const surprisedClosed = blendGnmSpeechEmotion({
      emotion: "surprised",
      intensity: 1,
      viseme: "closed",
    });
    expect(surprisedClosed.openxrWeights.outer_brow_raiser_l ?? 0).toBeGreaterThan(0.5);
    expect(surprisedClosed.gnmWeights.surprise ?? 0).toBe(0);
    expect(surprisedClosed.openxrWeights.jaw_drop ?? 0).toBe(0);
  });

  it("closed viseme alone: jaw_drop 0, lips sealed, press floors, zero GNM blend", () => {
    for (const viseme of ["closed", "PP"] as const) {
      const mapped = mapGnmViseme(viseme);
      expect(mapped.openxrWeights.jaw_drop ?? 0).toBe(0);
      expect(mapped.openxrWeights.lip_pressor_l ?? 0).toBeGreaterThanOrEqual(0.9);
      expect(mapped.openxrWeights.lips_toward ?? 0).toBeGreaterThanOrEqual(0.8);
      // Neutral is already sealed: semantically the seal is the zero blend.
      expect(Object.keys(mapped.gnmWeights)).toHaveLength(0);
      expect(estimateGnmLipGapMm(mapped.gnmWeights)).toBe(0);
      for (const channel of GNM_LIP_PARTING_OPENXR_CHANNELS) {
        expect(mapped.openxrWeights[channel] ?? 0, channel).toBe(0);
      }
    }
  });
});

describe("viseme jaw monotonicity with repo openness ordering", () => {
  it("jaw_drop is non-decreasing across rest < closed < teeth < rounded < wide < mid < open", () => {
    const ordered: (typeof CANONICAL_VISEMES)[number][] = [
      "rest",
      "closed",
      "teeth",
      "rounded",
      "wide",
      "mid",
      "open",
    ];
    const jawDrops = ordered.map((viseme) => mapGnmViseme(viseme).openxrWeights.jaw_drop ?? 0);
    const openness = ordered.map((viseme) => mapGnmViseme(viseme).openness);
    expect(openness).toEqual([0, 0.08, 0.2, 0.34, 0.46, 0.52, 0.78]);
    for (let index = 1; index < jawDrops.length; index += 1) {
      expect(jawDrops[index] ?? 0).toBeGreaterThanOrEqual(jawDrops[index - 1] ?? 0);
    }
    expect(jawDrops[0]).toBe(0);
    expect(jawDrops[1]).toBe(0);
    expect(jawDrops[6]).toBe(GNM_MOUTH_OPEN_CAP);
  });

  it("every accepted token's jaw_drop stays within the cap and sealed tokens stay at 0", () => {
    const tokens = ["rest", "sil", "closed", "PP", "teeth", "SS", "FV", "rounded", "OU", "wide", "E", "IH", "mid", "L", "open", "AA", "OH"] as const;
    for (const token of tokens) {
      const mapped = mapGnmViseme(token);
      expect(mapped.openxrWeights.jaw_drop ?? 0).toBeLessThanOrEqual(GNM_MOUTH_OPEN_CAP);
      if (mapped.sealed) expect(mapped.openxrWeights.jaw_drop ?? 0).toBe(0);
      expect(mapped.openxrWeights.tongue_out ?? 0).toBeLessThanOrEqual(
        (mapped.openxrWeights.jaw_drop ?? 0) * GNM_TONGUE_OUT_PER_JAW_DROP + 1e-12,
      );
    }
  });
});

describe("measured lip-gap geometry (GNM Head V4 table)", () => {
  it("exports the measured per-label lip-gap table and the 16 mm opening cap", () => {
    expect(GNM_LIP_GAP_MM).toEqual({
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
    });
    expect(Object.keys(GNM_LIP_GAP_MM).sort()).toEqual([...GNM_SEMANTIC_LABELS].sort());
    expect(GNM_MAX_OPENING_CAP_MM).toBe(16);
    expect(estimateGnmLipGapMm(blendGnmSpeechEmotion({ emotion: "happy", intensity: 1, viseme: "closed" }).gnmWeights)).toBeLessThanOrEqual(0.66);
  });

  it("estimates the gap as the weighted sum, ignoring non-finite/out-of-range weights", () => {
    expect(estimateGnmLipGapMm({})).toBe(0);
    expect(estimateGnmLipGapMm({ surprise: 1 })).toBeCloseTo(10.25, 10);
    expect(estimateGnmLipGapMm({ smile_wide: 0.5, stretch_face: 0.1 })).toBeCloseTo(8.332, 10);
    expect(estimateGnmLipGapMm({ surprise: Number.NaN, happy: Number.POSITIVE_INFINITY })).toBe(0);
    expect(estimateGnmLipGapMm({ surprise: -1 })).toBe(0);
    expect(estimateGnmLipGapMm({ surprise: 2 })).toBeCloseTo(10.25, 10);
  });

  it("sealed budget holds for closed/rest x every emotion x intensities {0,.5,1}", () => {
    for (const emotion of CANONICAL_EMOTIONS) {
      for (const viseme of ["closed", "rest", "PP", "sil"] as const) {
        for (const intensity of INTENSITIES) {
          const combined = blendGnmSpeechEmotion({ emotion, intensity, viseme });
          expect(combined.sealed).toBe(true);
          expect(estimateGnmLipGapMm(combined.gnmWeights), `${emotion}+${viseme}@${intensity}`).toBeLessThanOrEqual(0.66);
          expect(estimateGnmLipGapMm(combined.gnmWeights)).toBeLessThanOrEqual(0.4 + 1e-9);
        }
      }
    }
    expect(estimateGnmLipGapMm(mapGnmViseme("closed").gnmWeights)).toBe(0);
    expect(estimateGnmLipGapMm(mapGnmViseme("rest").gnmWeights)).toBe(0);
  });

  it("viseme order is closed/rest < teeth < rounded < wide < mid < open, >=1 mm apart, aliases consistent", () => {
    const gapOf = (viseme: string) => estimateGnmLipGapMm(mapGnmViseme(viseme).gnmWeights);
    const canonical = CANONICAL_VISEMES.map((viseme) => gapOf(viseme));
    // CANONICAL_VISEMES order is rest, closed, teeth, rounded, wide, mid, open.
    expect(canonical[0]).toBe(0);
    expect(canonical[1]).toBe(0);
    const ordered = canonical.slice(2);
    for (let index = 1; index < ordered.length; index += 1) {
      expect(ordered[index] ?? 0).toBeGreaterThan(ordered[index - 1] ?? 0);
      expect((ordered[index] ?? 0) - (ordered[index - 1] ?? 0)).toBeGreaterThanOrEqual(1);
    }
    expect(gapOf("teeth")).toBeGreaterThanOrEqual(2);
    expect(gapOf("teeth")).toBeLessThanOrEqual(4);
    expect(gapOf("open")).toBeGreaterThanOrEqual(14);
    expect(gapOf("open")).toBeLessThanOrEqual(16);
    // Aliases stay in their canonical group band, groups strictly ordered.
    const groups: string[][] = [
      ["teeth", "SS", "FV"],
      ["rounded", "OU"],
      ["wide", "E", "IH"],
      ["mid", "L"],
      ["open", "AA", "OH"],
    ];
    for (const token of ["SS", "FV"]) {
      expect(gapOf(token)).toBeGreaterThanOrEqual(2);
      expect(gapOf(token)).toBeLessThanOrEqual(4);
    }
    for (let group = 1; group < groups.length; group += 1) {
      const previousMax = Math.max(...(groups[group - 1] ?? []).map((token) => gapOf(token)));
      const currentMin = Math.min(...(groups[group] ?? []).map((token) => gapOf(token)));
      expect(currentMin - previousMax, `group ${group}`).toBeGreaterThanOrEqual(1);
    }
    for (const token of ["AA", "OH"]) {
      expect(gapOf(token)).toBeGreaterThanOrEqual(13);
      expect(gapOf(token)).toBeLessThanOrEqual(16);
    }
    // stretch_face is a wide-open-jaw label, not a teeth label: trace only.
    expect(mapGnmViseme("teeth").gnmWeights.stretch_face ?? 0).toBeLessThanOrEqual(0.05);
  });

  it("emotion bounds: neutral 0, anxious <=0.66, distressed <=2, angry <=4, pain <=6, happy <=9, surprised 9-12", () => {
    const gapOf = (emotion: GnmCanonicalEmotion) => estimateGnmLipGapMm(mapGnmEmotion(emotion, 1).gnmWeights);
    expect(gapOf("neutral")).toBe(0);
    expect(gapOf("anxious")).toBeLessThanOrEqual(0.66);
    expect(gapOf("distressed")).toBeLessThanOrEqual(2);
    expect(gapOf("angry")).toBeLessThanOrEqual(4);
    expect(gapOf("pain")).toBeLessThanOrEqual(6);
    expect(gapOf("happy")).toBeLessThanOrEqual(9);
    expect(gapOf("surprised")).toBeGreaterThanOrEqual(9);
    expect(gapOf("surprised")).toBeLessThanOrEqual(12);
    // No surprised smile: stretch_face never used for surprise.
    expect(mapGnmEmotion("surprised", 1).gnmWeights.stretch_face ?? 0).toBe(0);
    // Every pair distinct by estimated gap; pain distinct from anger.
    for (const first of CANONICAL_EMOTIONS) {
      for (const second of CANONICAL_EMOTIONS) {
        if (first < second) {
          expect(Math.abs(gapOf(first) - gapOf(second)), `${first}/${second}`).toBeGreaterThan(0.1);
        }
      }
    }
    expect(Math.abs(gapOf("pain") - gapOf("angry"))).toBeGreaterThan(0.5);
    expect(mapGnmEmotion("pain", 1).gnmWeights).not.toEqual(mapGnmEmotion("angry", 1).gnmWeights);
  });

  it("opening cap: every combined blend estimates <= 16 mm, scaling lip-parting labels only, ordering preserved", () => {
    for (const emotion of CANONICAL_EMOTIONS) {
      for (const viseme of CANONICAL_VISEMES) {
        const combined = blendGnmSpeechEmotion({ emotion, intensity: 1, viseme });
        expect(estimateGnmLipGapMm(combined.gnmWeights), `${emotion}+${viseme}`).toBeLessThanOrEqual(
          GNM_MAX_OPENING_CAP_MM,
        );
      }
    }
    // The cap really engages: surprised+open uncapped would sum far past 16.
    const surprised = mapGnmEmotion("surprised", 1);
    const open = mapGnmViseme("open");
    const cappedBlend = blendGnmSpeechEmotion({ emotion: "surprised", intensity: 1, viseme: "open" });
    const uncappedSum = estimateGnmLipGapMm(surprised.gnmWeights) + estimateGnmLipGapMm(open.gnmWeights);
    expect(uncappedSum).toBeGreaterThan(GNM_MAX_OPENING_CAP_MM);
    expect(estimateGnmLipGapMm(cappedBlend.gnmWeights)).toBeLessThan(uncappedSum);
    expect(estimateGnmLipGapMm(cappedBlend.gnmWeights)).toBeGreaterThan(estimateGnmLipGapMm(open.gnmWeights));
    // Only lip-parting labels scale down: pain squint (non-parting) is untouched,
    // while the open viseme stretch_face is scaled below its viseme-alone weight.
    // open carries no tongue_center at all (tongue-out label, not a jaw opener).
    const painOpen = blendGnmSpeechEmotion({ emotion: "pain", intensity: 1, viseme: "open" });
    expect(painOpen.gnmWeights.squint ?? 0).toBeCloseTo(mapGnmEmotion("pain", 1).gnmWeights.squint ?? 0, 10);
    expect(painOpen.gnmWeights.stretch_face ?? 0).toBeLessThan(open.gnmWeights.stretch_face ?? 0);
    expect(painOpen.gnmWeights.tongue_center ?? 0).toBe(0);
    expect(open.gnmWeights.tongue_center ?? 0).toBe(0);
    // Speech+emotion does not collapse the viseme ordering (estimated gaps).
    const orderedVisemes = ["teeth", "rounded", "wide", "mid", "open"] as const;
    for (const emotion of CANONICAL_EMOTIONS) {
      const gaps = orderedVisemes.map((viseme) =>
        estimateGnmLipGapMm(blendGnmSpeechEmotion({ emotion, intensity: 1, viseme }).gnmWeights),
      );
      for (let index = 1; index < gaps.length; index += 1) {
        expect(gaps[index] ?? 0, `${emotion} ${orderedVisemes[index]}`).toBeGreaterThan(gaps[index - 1] ?? 0);
      }
    }
  });
});

describe("tongue_center safety cap and soft-knee opening cap", () => {
  it("exports GNM_TONGUE_CENTER_CAP = 0.2 and caps tongue_center in every output", () => {
    expect(GNM_TONGUE_CENTER_CAP).toBe(0.2);
    // Viseme-alone and emotion-alone outputs.
    for (const token of VISEME_TOKENS) {
      expect(mapGnmViseme(token).gnmWeights.tongue_center ?? 0, token).toBeLessThanOrEqual(
        GNM_TONGUE_CENTER_CAP + 1e-12,
      );
    }
    // Every emotion x viseme token/alias x intensity combined blend.
    for (const emotion of CANONICAL_EMOTIONS) {
      for (const intensity of [0, 0.25, 0.5, 1] as const) {
        expect(mapGnmEmotion(emotion, intensity).gnmWeights.tongue_center ?? 0).toBeLessThanOrEqual(
          GNM_TONGUE_CENTER_CAP + 1e-12,
        );
        for (const token of VISEME_TOKENS) {
          const combined = blendGnmSpeechEmotion({ emotion, intensity, viseme: token });
          const tongueCenter = combined.gnmWeights.tongue_center ?? 0;
          expect(tongueCenter, `${emotion}+${token}@${intensity}`).toBeLessThanOrEqual(
            GNM_TONGUE_CENTER_CAP + 1e-12,
          );
          if (combined.sealed) {
            expect(tongueCenter, `${emotion}+${token}@${intensity} sealed`).toBe(0);
          }
          if (token === "open" || token === "AA" || token === "mid") {
            expect(tongueCenter, `${emotion}+${token}@${intensity}`).toBe(0);
          }
        }
      }
    }
    // open/AA/mid carry no tongue_center at all; L keeps a small capped gesture.
    for (const token of ["open", "AA", "mid"] as const) {
      expect(mapGnmViseme(token).gnmWeights.tongue_center ?? 0, token).toBe(0);
    }
    const lTongueCenter = mapGnmViseme("L").gnmWeights.tongue_center ?? 0;
    expect(lTongueCenter).toBeGreaterThan(0);
    expect(lTongueCenter).toBeLessThanOrEqual(0.15);
    expect(lTongueCenter).toBeLessThanOrEqual(GNM_TONGUE_CENTER_CAP);
  });

  it("coverage reasons say tongue_center is not a jaw opener and stretch_face+surprise still need a regional fit", () => {
    for (const viseme of ["mid", "open"] as const) {
      const reasons = gnmCoverageForViseme(viseme).reasons.join(" ");
      expect(reasons, viseme).toContain("stretch_face+surprise");
      expect(reasons, viseme).toContain("tongue_center is not used as a jaw opener");
      expect(reasons, viseme).toContain("also move the brow and eyes");
      expect(reasons, viseme).toContain("regional");
    }
    expect(gnmCoverageForViseme("L").reasons.join(" ")).toContain("tongue_center 0.10");
    expect(gnmCoverageForViseme("OH").reasons.join(" ")).toContain("stretch_face+surprise");
    expect(gnmCoverageForViseme("OH").reasons.join(" ")).toContain("not a jaw opener");
  });

  it("opening cap soft knee: every emotion x open sweep in 0.01 steps never decreases and never jumps > 0.3 mm", () => {
    for (const emotion of CANONICAL_EMOTIONS) {
      for (const viseme of ["open", "AA", "OH"] as const) {
        let previousGap: number | undefined;
        for (let step = 0; step <= 100; step += 1) {
          const intensity = step / 100;
          const gap = estimateGnmLipGapMm(
            blendGnmSpeechEmotion({ emotion, intensity, viseme }).gnmWeights,
          );
          expect(gap, `${emotion}+${viseme}@${intensity}`).toBeLessThanOrEqual(GNM_MAX_OPENING_CAP_MM);
          if (previousGap !== undefined) {
            expect(gap, `${emotion}+${viseme}@${intensity} decrease`).toBeGreaterThanOrEqual(
              previousGap - 1e-9,
            );
            expect(gap - previousGap, `${emotion}+${viseme}@${intensity} jump`).toBeLessThanOrEqual(0.3);
          }
          previousGap = gap;
        }
      }
    }
  });
});

describe("pain is distinct from anger and from sadness (PSPI channels)", () => {
  it("pain carries brow lowerer + cheek raiser + lid tightener + nose wrinkler/upper lip + eye closure", () => {
    const pain = mapGnmEmotion("pain", 1);
    expect(pain.openxrWeights.brow_lowerer_l ?? 0).toBeGreaterThan(0.5);
    expect(pain.openxrWeights.cheek_raiser_l ?? 0).toBeGreaterThan(0.5);
    expect(pain.openxrWeights.lid_tightener_l ?? 0).toBeGreaterThan(0.5);
    expect(pain.openxrWeights.nose_wrinkler_l ?? 0).toBeGreaterThan(0.5);
    expect(pain.openxrWeights.upper_lip_raiser_l ?? 0).toBeGreaterThan(0.5);
    expect(pain.openxrWeights.eyes_closed_l ?? 0).toBeGreaterThan(0);
    expect(pain.openxrWeights.eyes_closed_r ?? 0).toBeGreaterThan(0);
  });

  it("pain differs from angry (eye closure, cheek raise) and from distressed (inner brow raise, chin raise)", () => {
    const pain = mapGnmEmotion("pain", 1);
    const angry = mapGnmEmotion("angry", 1);
    const distressed = mapGnmEmotion("distressed", 1);
    expect(expressionKey(pain)).not.toBe(expressionKey(angry));
    expect(expressionKey(pain)).not.toBe(expressionKey(distressed));
    expect(pain.openxrWeights.eyes_closed_l ?? 0).toBeGreaterThan(angry.openxrWeights.eyes_closed_l ?? 0);
    expect(pain.openxrWeights.inner_brow_raiser_l ?? 0).toBeLessThan(distressed.openxrWeights.inner_brow_raiser_l ?? 0);
    expect(pain.openxrWeights.chin_raiser_b ?? 0).toBeLessThan(distressed.openxrWeights.chin_raiser_b ?? 0);
  });
});

describe("aliases and fallback", () => {
  it.each([
    ["calm", "neutral"],
    ["neutral", "neutral"],
    ["anxious", "anxious"],
    ["concerned", "anxious"],
    ["distressed", "distressed"],
    ["sad", "distressed"],
    ["angry", "angry"],
    ["frustrated", "angry"],
    ["happy", "happy"],
    ["relieved", "happy"],
    ["surprised", "surprised"],
    ["pain", "pain"],
    ["wincing", "pain"],
  ] as const)("emotion alias %s resolves to canonical %s with identical weights", (alias, canonical) => {
    expect(resolveGnmEmotion(alias)).toEqual({
      requestedEmotion: alias,
      canonicalEmotion: canonical,
      usedFallback: false,
    });
    const viaAlias = mapGnmEmotion(alias, 1);
    const viaCanonical = mapGnmEmotion(canonical, 1);
    expect(viaAlias.canonicalEmotion).toBe(viaCanonical.canonicalEmotion);
    expect(viaAlias.gnmWeights).toEqual(viaCanonical.gnmWeights);
    expect(viaAlias.openxrWeights).toEqual(viaCanonical.openxrWeights);
    expect(viaAlias.usedFallback).toBe(false);
    expect(viaAlias.aliasScale).toBe(1);
    expect(viaAlias.appliedScale).toBe(1);
  });

  it.each([
    ["sil", "rest"],
    ["rest", "rest"],
    ["PP", "closed"],
    ["pp", "closed"],
    ["closed", "closed"],
    ["SS", "teeth"],
    ["FV", "teeth"],
    ["teeth", "teeth"],
    ["OU", "rounded"],
    ["rounded", "rounded"],
    ["E", "wide"],
    ["IH", "wide"],
    ["wide", "wide"],
    ["L", "mid"],
    ["mid", "mid"],
    ["AA", "open"],
    ["OH", "open"],
    ["open", "open"],
  ] as const)("viseme alias %s resolves to canonical %s", (alias, canonical) => {
    const resolved = resolveGnmViseme(alias);
    expect(resolved.canonicalViseme).toBe(canonical);
    expect(resolved.usedFallback).toBe(false);
    const mapped = mapGnmViseme(alias);
    expect(mapped.canonicalViseme).toBe(canonical);
    expect(mapped.openness).toBe(mapGnmViseme(resolved.canonicalViseme).openness);
  });

  it("reassured resolves to happy at a soft-smile alias scale, exposed in the result", () => {
    expect(resolveGnmEmotion("reassured")).toEqual({
      requestedEmotion: "reassured",
      canonicalEmotion: "happy",
      usedFallback: false,
    });
    const reassured = mapGnmEmotion("reassured", 1);
    const happy = mapGnmEmotion("happy", 1);
    expect(reassured.aliasScale).toBe(0.3);
    expect(reassured.appliedScale).toBe(0.3);
    expect(happy.aliasScale).toBe(1);
    for (const label of GNM_SEMANTIC_LABELS) {
      expect(reassured.gnmWeights[label] ?? 0).toBeCloseTo((happy.gnmWeights[label] ?? 0) * 0.3, 10);
    }
    for (const channel of OPENXR_CHANNELS) {
      expect(reassured.openxrWeights[channel] ?? 0).toBeCloseTo((happy.openxrWeights[channel] ?? 0) * 0.3, 10);
    }
    expect(estimateGnmLipGapMm(reassured.gnmWeights)).toBeLessThan(estimateGnmLipGapMm(happy.gnmWeights));
    expect(estimateGnmLipGapMm(reassured.gnmWeights)).toBeGreaterThan(0);
    expect(mapGnmEmotion("reassured", 0.5).appliedScale).toBeCloseTo(0.15, 10);
    const blended = blendGnmSpeechEmotion({ emotion: "reassured", intensity: 1, viseme: "wide" });
    expect(blended.aliasScale).toBe(0.3);
    expect(blended.appliedScale).toBe(0.3);
  });

  it("unknown emotion falls back to neutral and is flagged", () => {
    const mapped = mapGnmEmotion("elated-unknown", 1);
    expect(mapped.canonicalEmotion).toBe("neutral");
    expect(mapped.usedFallback).toBe(true);
    expect(Object.keys(mapped.gnmWeights)).toHaveLength(0);
    expect(Object.keys(mapped.openxrWeights)).toHaveLength(0);
    const combined = blendGnmSpeechEmotion({ emotion: "???", intensity: 1, viseme: "open" });
    expect(combined.canonicalEmotion).toBe("neutral");
    expect(combined.usedEmotionFallback).toBe(true);
  });

  it("unknown viseme falls back to rest and is flagged", () => {
    const resolved = resolveGnmViseme("ZZZ");
    expect(resolved).toEqual({
      requestedViseme: "ZZZ",
      visemeToken: "rest",
      canonicalViseme: "rest",
      usedFallback: true,
    });
    const combined = blendGnmSpeechEmotion({ emotion: "happy", intensity: 1, viseme: "ZZZ" });
    expect(combined.usedVisemeFallback).toBe(true);
    expect(combined.canonicalViseme).toBe("rest");
    expect(combined.sealed).toBe(true);
  });
});

describe("intensity clamping and non-finite handling", () => {
  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -0.5, -1])(
    "non-finite or negative intensity %s is treated as 0",
    (intensity) => {
      const mapped = mapGnmEmotion("pain", intensity);
      expect(mapped.intensity).toBe(0);
      expect(Object.keys(mapped.gnmWeights)).toHaveLength(0);
      expect(Object.keys(mapped.openxrWeights)).toHaveLength(0);
    },
  );

  it("out-of-range intensity above 1 clamps to 1", () => {
    const clamped = mapGnmEmotion("surprised", 2);
    const full = mapGnmEmotion("surprised", 1);
    expect(clamped.intensity).toBe(1);
    expect(clamped.gnmWeights).toEqual(full.gnmWeights);
    expect(clamped.openxrWeights).toEqual(full.openxrWeights);
    const combined = blendGnmSpeechEmotion({ emotion: "happy", intensity: 99, viseme: "wide" });
    const combinedFull = blendGnmSpeechEmotion({ emotion: "happy", intensity: 1, viseme: "wide" });
    expect(combined.gnmWeights).toEqual(combinedFull.gnmWeights);
    expect(combined.openxrWeights).toEqual(combinedFull.openxrWeights);
  });

  it("intensity is monotonic non-decreasing for every emotion and channel", () => {
    for (const emotion of CANONICAL_EMOTIONS) {
      const atZero = mapGnmEmotion(emotion, 0);
      const atHalf = mapGnmEmotion(emotion, 0.5);
      const atFull = mapGnmEmotion(emotion, 1);
      for (const key of GNM_SEMANTIC_LABELS) {
        expect(atHalf.gnmWeights[key] ?? 0).toBeGreaterThanOrEqual(atZero.gnmWeights[key] ?? 0);
        expect(atFull.gnmWeights[key] ?? 0).toBeGreaterThanOrEqual(atHalf.gnmWeights[key] ?? 0);
      }
      for (const key of OPENXR_CHANNELS) {
        expect(atHalf.openxrWeights[key] ?? 0).toBeGreaterThanOrEqual(atZero.openxrWeights[key] ?? 0);
        expect(atFull.openxrWeights[key] ?? 0).toBeGreaterThanOrEqual(atHalf.openxrWeights[key] ?? 0);
      }
    }
  });
});

describe("determinism, distinctness, symmetry, non-mutation", () => {
  it("identical inputs give deeply equal fresh outputs", () => {
    const input = { emotion: "pain", intensity: 0.7, viseme: "closed" };
    const first = blendGnmSpeechEmotion(input);
    const second = blendGnmSpeechEmotion(input);
    expect(first).toEqual(second);
    expect(first.gnmWeights).not.toBe(second.gnmWeights);
    expect(first.openxrWeights).not.toBe(second.openxrWeights);
    expect(gnmExpressionCoverage()).toEqual(gnmExpressionCoverage());
  });

  it("every pair of canonical emotions is distinct at intensity 1", () => {
    const keys = new Map<string, GnmCanonicalEmotion>();
    for (const emotion of CANONICAL_EMOTIONS) {
      const key = expressionKey(mapGnmEmotion(emotion, 1));
      const prior = keys.get(key);
      expect(prior, `emotion ${emotion} collides with ${prior}`).toBeUndefined();
      keys.set(key, emotion);
    }
    expect(keys.size).toBe(CANONICAL_EMOTIONS.length);
  });

  it("left/right paired channels and labels are symmetric across the whole table", () => {
    const pairs = leftRightPairs();
    expect(pairs.length).toBeGreaterThan(20);
    for (const emotion of CANONICAL_EMOTIONS) {
      for (const viseme of CANONICAL_VISEMES) {
        for (const intensity of INTENSITIES) {
          const combined = blendGnmSpeechEmotion({ emotion, intensity, viseme });
          for (const [left, right] of pairs) {
            expect(combined.openxrWeights[left] ?? 0).toBe(combined.openxrWeights[right] ?? 0);
          }
          expect(combined.gnmWeights.wink_left ?? 0).toBe(combined.gnmWeights.wink_right ?? 0);
          expect(combined.gnmWeights.mouth_left ?? 0).toBe(combined.gnmWeights.mouth_right ?? 0);
        }
      }
    }
  });

  it("does not mutate frozen combined or interpolation inputs", () => {
    const combinedInput = Object.freeze({ emotion: "surprised", intensity: 1, viseme: "closed" });
    const combinedSnapshot = { ...combinedInput };
    const combined = blendGnmSpeechEmotion(combinedInput);
    expect(combinedInput).toEqual(combinedSnapshot);
    expect(combined.sealed).toBe(true);

    const interpolationInput = Object.freeze({
      from: Object.freeze({ emotion: "neutral", intensity: 1 }),
      to: Object.freeze({ emotion: "pain", intensity: 1 }),
      progress: 0.5,
    });
    const interpolationSnapshot = JSON.parse(JSON.stringify(interpolationInput)) as unknown;
    const interpolated = interpolateGnmEmotionExpression(interpolationInput);
    expect(interpolated.progress).toBe(0.5);
    expect(interpolated.gnmWeights.squint ?? 0).toBeGreaterThan(0);
    expect(JSON.parse(JSON.stringify(interpolationInput)) as unknown).toEqual(interpolationSnapshot);
    expect(interpolationInput.from).toEqual({ emotion: "neutral", intensity: 1 });
    expect(interpolationInput.to).toEqual({ emotion: "pain", intensity: 1 });
  });
});

describe("interpolation between emotion states", () => {
  it("endpoints reproduce the from and to expressions", () => {
    const input = {
      from: { emotion: "neutral", intensity: 1 },
      to: { emotion: "pain", intensity: 1 },
      progress: 0,
    };
    const atStart = interpolateGnmEmotionExpression({ ...input, progress: 0 });
    const atEnd = interpolateGnmEmotionExpression({ ...input, progress: 1 });
    const fromMapped = mapGnmEmotion("neutral", 1);
    const toMapped = mapGnmEmotion("pain", 1);
    expect(atStart.gnmWeights).toEqual(fromMapped.gnmWeights);
    expect(atStart.openxrWeights).toEqual(fromMapped.openxrWeights);
    expect(atEnd.progress).toBe(1);
    for (const channel of OPENXR_CHANNELS) {
      expect(atEnd.openxrWeights[channel] ?? 0).toBeCloseTo(toMapped.openxrWeights[channel] ?? 0, 10);
    }
    for (const label of GNM_SEMANTIC_LABELS) {
      expect(atEnd.gnmWeights[label] ?? 0).toBeCloseTo(toMapped.gnmWeights[label] ?? 0, 10);
    }
  });

  it("midpoint weights lie between the endpoints and progress clamps / non-finite becomes 0", () => {
    const fromMapped = mapGnmEmotion("anxious", 1);
    const toMapped = mapGnmEmotion("happy", 1);
    const mid = interpolateGnmEmotionExpression({
      from: { emotion: "anxious", intensity: 1 },
      to: { emotion: "happy", intensity: 1 },
      progress: 0.5,
    });
    for (const key of OPENXR_CHANNELS) {
      const low = Math.min(fromMapped.openxrWeights[key] ?? 0, toMapped.openxrWeights[key] ?? 0);
      const high = Math.max(fromMapped.openxrWeights[key] ?? 0, toMapped.openxrWeights[key] ?? 0);
      const value = mid.openxrWeights[key] ?? 0;
      expect(value).toBeGreaterThanOrEqual(low - 1e-12);
      expect(value).toBeLessThanOrEqual(high + 1e-12);
    }
    const clampedHigh = interpolateGnmEmotionExpression({
      from: { emotion: "neutral" },
      to: { emotion: "happy" },
      progress: 5,
    });
    expect(clampedHigh.progress).toBe(1);
    const nanProgress = interpolateGnmEmotionExpression({
      from: { emotion: "neutral" },
      to: { emotion: "happy" },
      progress: Number.NaN,
    });
    expect(nanProgress.progress).toBe(0);
    expect(nanProgress.fromCanonicalEmotion).toBe("neutral");
    expect(nanProgress.toCanonicalEmotion).toBe("happy");
  });

  it("flags fallback when either endpoint emotion is unknown", () => {
    const result = interpolateGnmEmotionExpression({
      from: { emotion: "mystery" },
      to: { emotion: "pain" },
      progress: 0.25,
    });
    expect(result.fromUsedFallback).toBe(true);
    expect(result.toUsedFallback).toBe(false);
    expect(result.usedFallback).toBe(true);
    expect(result.fromCanonicalEmotion).toBe("neutral");
  });
});

describe("coverage helper", () => {
  it("covers every canonical emotion and viseme with totals that sum", () => {
    const report = gnmExpressionCoverage();
    expect(report.entries).toHaveLength(14);
    expect(report.totals).toEqual({
      total: 14,
      emotions: 7,
      visemes: 7,
      clean: 4,
      composite: 4,
      requiresRegionalPcaFit: 6,
    });
    expect(report.totals.clean + report.totals.composite + report.totals.requiresRegionalPcaFit).toBe(
      report.totals.total,
    );
    const emotionNames = report.entries.filter((entry) => entry.kind === "emotion").map((entry) => entry.name);
    const visemeNames = report.entries.filter((entry) => entry.kind === "viseme").map((entry) => entry.name);
    expect(emotionNames).toEqual([...CANONICAL_EMOTIONS]);
    expect(visemeNames).toEqual([...CANONICAL_VISEMES]);
    expect(report.pcaRegionDims.total).toBe(383);
    expect(report.claimScope).toBe("authored_gnm_expression_mapping");
    expect(report.notEvidenceFor).toContain("validated affect recognition");
  });

  it("every entry has a valid status, known labels, reasons, and honest missing regions", () => {
    const report = gnmExpressionCoverage();
    for (const entry of report.entries) {
      expect(["clean", "composite", "requires_regional_pca_fit"]).toContain(entry.status);
      for (const label of entry.gnmLabels) expect(KNOWN_GNM.has(label)).toBe(true);
      for (const channel of entry.openxrChannels) expect(KNOWN_OPENXR.has(channel)).toBe(true);
      expect(entry.reasons.length).toBeGreaterThan(0);
      if (entry.status === "requires_regional_pca_fit") {
        expect(entry.missingRegions.length).toBeGreaterThan(0);
      }
    }
    const byName = new Map(report.entries.map((entry) => [`${entry.kind}:${entry.name}`, entry]));
    expect(byName.get("emotion:neutral")?.status).toBe("clean");
    expect(byName.get("emotion:surprised")?.status).toBe("clean");
    expect(byName.get("viseme:closed")?.status).toBe("requires_regional_pca_fit");
    expect(byName.get("viseme:open")?.status).toBe("requires_regional_pca_fit");
    expect(byName.get("viseme:mid")?.status).toBe("requires_regional_pca_fit");
    expect(byName.get("emotion:pain")?.status).toBe("requires_regional_pca_fit");
    const closedMissing = byName.get("viseme:closed")?.missingRegions.join(" ") ?? "";
    expect(closedMissing).toContain("lip seal with jaw closed");
    expect(closedMissing).toContain("jaw-only");
    // Measured-geometry honesty: neutral is the sealed pose; no label seals by adding.
    const restReasons = byName.get("viseme:rest")?.reasons.join(" ") ?? "";
    expect(restReasons).toContain("already in contact");
    expect(restReasons).toContain("zero blend");
    expect(restReasons).not.toContain("approximate resting lip contact");
    const closedReasons = byName.get("viseme:closed")?.reasons.join(" ") ?? "";
    expect(closedReasons).toContain("neutral is sealed");
    expect(closedReasons).toContain("lips_roll_in (+10.55 mm)");
    const anxiousReasons = byName.get("emotion:anxious")?.reasons.join(" ") ?? "";
    expect(anxiousReasons).not.toContain("approximated by lips_roll_in/compress_face");
    const openMissing = byName.get("viseme:open")?.missingRegions.join(" ") ?? "";
    expect(openMissing).toContain("jaw-only");
  });

  it("alias coverage is honest: FV labiodental, concerned brow, reassured happy-group", () => {
    const fv = gnmCoverageForViseme("FV");
    expect(fv.status).toBe("requires_regional_pca_fit");
    expect(fv.canonicalName).toBe("teeth");
    expect(fv.reasons.join(" ")).toContain("labiodental");

    const concerned = gnmCoverageForEmotion("concerned");
    expect(concerned.canonicalName).toBe("anxious");
    expect(concerned.status).toBe("requires_regional_pca_fit");
    expect(concerned.missingRegions.join(" ")).toContain("brow");

    const reassured = gnmCoverageForEmotion("reassured");
    expect(reassured.canonicalName).toBe("happy");
    expect(reassured.usedFallback).toBe(false);
    expect(reassured.reasons.join(" ")).toContain("soft smile");
    expect(reassured.reasons.join(" ")).toContain("aliasScale 0.3");

    const unknown = gnmCoverageForEmotion("mystery");
    expect(unknown.canonicalName).toBe("neutral");
    expect(unknown.usedFallback).toBe(true);
  });
});

describe("regional-PCA-calibrated clinical preset catalog (14 states)", () => {
  const FLAGGED_IDS = [
    "emotion:anxious",
    "emotion:distressed",
    "emotion:pain",
    "viseme:closed",
    "viseme:mid",
    "viseme:open",
  ] as const;

  it("catalog covers all 14 canonical states in coverage order, 7 emotions + 7 visemes", () => {
    expect(GNM_CLINICAL_EXPRESSION_PRESETS).toHaveLength(14);
    expect(GNM_CLINICAL_EXPRESSION_STATE_IDS).toEqual([
      ...CANONICAL_EMOTIONS.map((name) => `emotion:${name}`),
      ...CANONICAL_VISEMES.map((name) => `viseme:${name}`),
    ]);
    expect(new Set(GNM_CLINICAL_EXPRESSION_PRESETS.map((preset) => preset.id)).size).toBe(14);
    expect(GNM_CLINICAL_EXPRESSION_PRESETS.filter((preset) => preset.kind === "emotion")).toHaveLength(7);
    expect(GNM_CLINICAL_EXPRESSION_PRESETS.filter((preset) => preset.kind === "viseme")).toHaveLength(7);
    for (const preset of GNM_CLINICAL_EXPRESSION_PRESETS) {
      expect(preset.name).toBe(preset.canonicalName);
      expect(preset.claimScope).toBe("authored_gnm_expression_mapping");
      expect(preset.notEvidenceFor).toContain("clinical scoring");
      expectWeightsInRange(preset.gnmWeights, KNOWN_GNM);
      expectWeightsInRange(preset.openxrWeights, KNOWN_OPENXR);
    }
  });

  it("builder reproduces catalog entries, resolves aliases and {kind,name} inputs, flags fallback", () => {
    for (const preset of GNM_CLINICAL_EXPRESSION_PRESETS) {
      expect(buildGnmClinicalExpressionPreset({ kind: preset.kind, name: preset.canonicalName })).toEqual(preset);
      expect(buildGnmClinicalExpressionPreset(preset.canonicalName)).toEqual(preset);
    }
    const viaAlias = buildGnmClinicalExpressionPreset("sad");
    expect(viaAlias.kind).toBe("emotion");
    expect(viaAlias.canonicalName).toBe("distressed");
    expect(viaAlias.gnmWeights).toEqual(buildGnmClinicalExpressionPreset("distressed").gnmWeights);
    expect(viaAlias.regions).toEqual(buildGnmClinicalExpressionPreset("distressed").regions);
    const viaVisemeAlias = buildGnmClinicalExpressionPreset("PP");
    expect(viaVisemeAlias.kind).toBe("viseme");
    expect(viaVisemeAlias.canonicalName).toBe("closed");
    expect(viaVisemeAlias.sealed).toBe(true);
    const unknown = buildGnmClinicalExpressionPreset("mystery-state");
    expect(unknown.canonicalName).toBe("neutral");
    expect(unknown.usedFallback).toBe(true);
    // Fresh copies: mutating a built preset does not leak into the next build.
    const first = buildGnmClinicalExpressionPreset("pain");
    Object.assign(first.gnmWeights, { surprise: 0.9 });
    const second = buildGnmClinicalExpressionPreset("pain");
    expect(second.gnmWeights.surprise ?? 0).toBe(0);
    expect(second.gnmWeights).not.toBe(first.gnmWeights);
    expect(buildGnmClinicalExpressionCatalog()).toEqual([...GNM_CLINICAL_EXPRESSION_PRESETS]);
  });

  it("the 6 previously flagged states are exactly the coverage requires_regional_pca_fit states", () => {
    expect(GNM_PREVIOUSLY_REQUIRES_REGIONAL_PCA_FIT_IDS).toEqual(FLAGGED_IDS);
    const report = gnmExpressionCoverage();
    const flaggedByCoverage = report.entries
      .filter((entry) => entry.status === "requires_regional_pca_fit")
      .map((entry) => `${entry.kind}:${entry.name}`);
    expect([...flaggedByCoverage].sort()).toEqual([...FLAGGED_IDS].sort());
    for (const preset of GNM_CLINICAL_EXPRESSION_PRESETS) {
      const flagged = (FLAGGED_IDS as readonly string[]).includes(preset.id);
      expect(preset.previouslyRequiredRegionalPcaFit, preset.id).toBe(flagged);
      // Coverage layer stays honest and unchanged: flagged states still
      // report requires_regional_pca_fit at the GNM-label level.
      expect(preset.coverageStatus, preset.id).toBe(
        flagged ? "requires_regional_pca_fit" : preset.coverageStatus,
      );
      if (flagged) {
        expect(preset.regionalCalibrationNotes.join(" "), preset.id).toContain(
          "Authored regional calibration (no PCA fit run):",
        );
        expect(preset.regionalCalibrationNotes.join(" "), preset.id).not.toContain(
          "Regional PCA calibration:",
        );
      }
    }
  });

  it("every preset carries all four bounded regional weights with the calibrated values", () => {
    const expectedRegions: Record<string, Record<string, number>> = {
      "emotion:neutral": { brow: 0, eye_lid: 0, cheek_nasolabial: 0, mouth_jaw: 0 },
      "emotion:anxious": { brow: 0.75, eye_lid: 0.4, cheek_nasolabial: 0.25, mouth_jaw: 0.45 },
      "emotion:distressed": { brow: 0.85, eye_lid: 0.2, cheek_nasolabial: 0, mouth_jaw: 0.85 },
      "emotion:angry": { brow: 0.9, eye_lid: 0.65, cheek_nasolabial: 0.7, mouth_jaw: 0.65 },
      "emotion:happy": { brow: 0.15, eye_lid: 0.25, cheek_nasolabial: 0.65, mouth_jaw: 0.85 },
      "emotion:surprised": { brow: 0.85, eye_lid: 0.8, cheek_nasolabial: 0, mouth_jaw: 0.4 },
      "emotion:pain": { brow: 0.9, eye_lid: 0.85, cheek_nasolabial: 0.85, mouth_jaw: 0.35 },
      "viseme:rest": { brow: 0, eye_lid: 0, cheek_nasolabial: 0, mouth_jaw: 0 },
      "viseme:closed": { brow: 0, eye_lid: 0, cheek_nasolabial: 0, mouth_jaw: 0.9 },
      "viseme:teeth": { brow: 0, eye_lid: 0, cheek_nasolabial: 0.1, mouth_jaw: 0.55 },
      "viseme:rounded": { brow: 0, eye_lid: 0, cheek_nasolabial: 0, mouth_jaw: 0.85 },
      "viseme:wide": { brow: 0, eye_lid: 0, cheek_nasolabial: 0.15, mouth_jaw: 0.8 },
      "viseme:mid": { brow: 0, eye_lid: 0, cheek_nasolabial: 0, mouth_jaw: 0.3 },
      "viseme:open": { brow: 0, eye_lid: 0, cheek_nasolabial: 0, mouth_jaw: 0.55 },
    };
    for (const preset of GNM_CLINICAL_EXPRESSION_PRESETS) {
      expect(Object.keys(preset.regions).sort()).toEqual([...GNM_CLINICAL_FACIAL_REGIONS].sort());
      expect(preset.regions, preset.id).toEqual(expectedRegions[preset.id]);
      for (const region of GNM_CLINICAL_FACIAL_REGIONS) {
        expect(preset.regions[region], preset.id).toBeGreaterThanOrEqual(0);
        expect(preset.regions[region], preset.id).toBeLessThanOrEqual(1);
      }
    }
    // Flagged-state isolation spot checks: mid/open carry no brow/eye leak from
    // the stretch_face+surprise label samples; closed presses with jaw shut.
    const byId = new Map(GNM_CLINICAL_EXPRESSION_PRESETS.map((preset) => [preset.id, preset]));
    expect(byId.get("viseme:mid")?.regions).toEqual({ brow: 0, eye_lid: 0, cheek_nasolabial: 0, mouth_jaw: 0.3 });
    expect(byId.get("viseme:open")?.regions.brow).toBe(0);
    expect(byId.get("viseme:open")?.regions.eye_lid).toBe(0);
    expect(byId.get("viseme:closed")?.openxrWeights.jaw_drop ?? 0).toBe(0);
    expect(byId.get("emotion:pain")?.regions.eye_lid).toBeGreaterThan(
      byId.get("emotion:angry")?.regions.eye_lid ?? 0,
    );
  });

  it("regions equal the per-region maximum of openxrWeights for all 14 presets (explicit channel lists)", () => {
    const regionChannels: Record<string, readonly OpenXrChannel[]> = {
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
      // AU10 upper_lip_raiser is cheek_nasolabial; dimpler is mouth_jaw.
      cheek_nasolabial: [
        "cheek_raiser_l",
        "cheek_raiser_r",
        "cheek_puff_l",
        "cheek_puff_r",
        "cheek_suck_l",
        "cheek_suck_r",
        "nose_wrinkler_l",
        "nose_wrinkler_r",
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
    const catalog = buildGnmClinicalExpressionCatalog();
    expect(catalog).toHaveLength(14);
    for (const preset of catalog) {
      for (const region of GNM_CLINICAL_FACIAL_REGIONS) {
        const channels = regionChannels[region] ?? [];
        const expected = Math.max(0, ...channels.map((channel) => preset.openxrWeights[channel] ?? 0));
        expect(preset.regions[region], `${preset.id}:${region}`).toBe(expected);
      }
    }
  });

  it("mid/open notes scope the no-leak claim to openxrWeights/compactWeights; gnmWeights still use whole-face labels", () => {
    const byId = new Map(GNM_CLINICAL_EXPRESSION_PRESETS.map((preset) => [preset.id, preset]));
    for (const id of ["viseme:mid", "viseme:open"] as const) {
      const preset = byId.get(id);
      const notes = preset?.regionalCalibrationNotes.join(" ") ?? "";
      expect(notes, id).toContain("Authored regional calibration (no PCA fit run):");
      expect(notes, id).toContain("only for openxrWeights/compactWeights");
      expect(notes, id).toContain("gnmWeights still use");
      expect(notes, id).toContain("whole-face labels");
      // Positive control for the scoping: the semantic side really still
      // uses the bundling whole-face labels, while the regional (OpenXR)
      // side carries no brow/eye leak.
      expect(preset?.gnmWeights.stretch_face ?? 0, id).toBeGreaterThan(0);
      expect(preset?.gnmWeights.surprise ?? 0, id).toBeGreaterThan(0);
      expect(preset?.regions.brow, id).toBe(0);
      expect(preset?.regions.eye_lid, id).toBe(0);
      expect(preset?.coverageStatus, id).toBe("requires_regional_pca_fit");
    }
  });

  it("rest is the zero preset and closed is sealed with jaw 0 and zero semantic blend", () => {
    const byId = new Map(GNM_CLINICAL_EXPRESSION_PRESETS.map((preset) => [preset.id, preset]));
    const rest = byId.get("viseme:rest");
    expect(rest?.sealed).toBe(true);
    expect(Object.keys(rest?.gnmWeights ?? {})).toHaveLength(0);
    expect(Object.keys(rest?.openxrWeights ?? {})).toHaveLength(0);
    expect(rest?.morphTargetCount).toBe(0);
    const closed = byId.get("viseme:closed");
    expect(closed?.sealed).toBe(true);
    expect(Object.keys(closed?.gnmWeights ?? {})).toHaveLength(0);
    expect(closed?.estimatedLipGapMm).toBe(0);
    expect(closed?.compactWeights.lip_press).toBe(0.9);
    expect(closed?.compactWeights.jaw_drop ?? 0).toBe(0);
  });
});

describe("validateClinicalExpressionSafety", () => {
  it("all 14 clinical presets pass, individually and as an array", () => {
    for (const preset of GNM_CLINICAL_EXPRESSION_PRESETS) {
      const report = validateClinicalExpressionSafety(preset);
      expect(report.ok, preset.id).toBe(true);
      expect(report.issues, preset.id).toEqual([]);
      expect(report.tongueClearanceMm, preset.id).toBeGreaterThanOrEqual(
        GNM_CLINICAL_TONGUE_CLEARANCE_MIN_MM,
      );
      expect(report.tongueProtrusionMm, preset.id).toBe(0);
    }
    const combined = validateClinicalExpressionSafety([...GNM_CLINICAL_EXPRESSION_PRESETS]);
    expect(combined.ok).toBe(true);
    expect(combined.issues).toEqual([]);
  });

  it("empty array fails closed with no_candidates instead of vacuously passing", () => {
    const report = validateClinicalExpressionSafety([]);
    expect(report.ok).toBe(false);
    expect(report.checks.weightsInRange).toBe(false);
    expect(report.issues.join(" ")).toContain("no_candidates:");
  });

  it("raw mapper outputs pass except raw visemes carrying tongue drivers, which now fail tongueProtrusionZero", () => {
    // Emotions carry no tongue channels, so every raw emotion passes.
    for (const emotion of CANONICAL_EMOTIONS) {
      expect(validateClinicalExpressionSafety(mapGnmEmotion(emotion, 1)).ok, emotion).toBe(true);
    }
    // Raw visemes without any tongue driver pass (regions derived when absent).
    for (const viseme of ["rest", "closed", "teeth", "rounded", "wide"] as const) {
      expect(validateClinicalExpressionSafety(mapGnmViseme(viseme)).ok, viseme).toBe(true);
    }
    // The raw "open" row carries tongue_out 0.1 (and tongue_down), so it must
    // now FAIL the clinical validator (clinical requirement: zero
    // protrusion), while the catalog "open" preset passes.
    const rawOpen = mapGnmViseme("open");
    expect(rawOpen.openxrWeights.tongue_out ?? 0).toBeGreaterThan(0);
    const rawOpenReport = validateClinicalExpressionSafety(rawOpen);
    expect(rawOpenReport.ok).toBe(false);
    expect(rawOpenReport.checks.tongueProtrusionZero).toBe(false);
    expect(rawOpenReport.issues.join(" ")).toContain("tongue_protrusion_past_lower_teeth");
    expect(validateClinicalExpressionSafety(buildGnmClinicalExpressionPreset("open")).ok).toBe(true);
    // Raw "mid" likewise carries tongue_up/tongue_down and fails; its preset passes.
    const rawMidReport = validateClinicalExpressionSafety(mapGnmViseme("mid"));
    expect(rawMidReport.ok).toBe(false);
    expect(rawMidReport.checks.tongueProtrusionZero).toBe(false);
    expect(validateClinicalExpressionSafety(buildGnmClinicalExpressionPreset("mid")).ok).toBe(true);
  });

  it("clinical presets zero every tongue-out driver (raw open viseme carries tongue_out)", () => {
    // Positive control: the raw open row legitimately carries tongue_out 0.1
    // within its jaw-relative cap; the calibrated preset drops it to 0.
    expect(mapGnmViseme("open").openxrWeights.tongue_out ?? 0).toBeGreaterThan(0);
    for (const preset of GNM_CLINICAL_EXPRESSION_PRESETS) {
      expect(preset.gnmWeights.tongue_center ?? 0, preset.id).toBe(0);
      expect(preset.openxrWeights.tongue_out ?? 0, preset.id).toBe(0);
      expect(preset.openxrWeights.tongue_left ?? 0, preset.id).toBe(0);
      expect(preset.openxrWeights.tongue_right ?? 0, preset.id).toBe(0);
      expect(preset.openxrWeights.tongue_up ?? 0, preset.id).toBe(0);
      expect(preset.openxrWeights.tongue_down ?? 0, preset.id).toBe(0);
      expect(preset.tongueFrontMm, preset.id).toBe(GNM_TONGUE_FRONT_NEUTRAL_MM);
      expect(preset.tongueClearanceMm, preset.id).toBeCloseTo(5.9, 10);
      expect(preset.tongueClearanceMm, preset.id).toBeGreaterThanOrEqual(
        GNM_CLINICAL_TONGUE_CLEARANCE_MIN_MM,
      );
      expect(preset.tongueProtrusionMm, preset.id).toBe(0);
    }
  });

  it("sealed presets respect the 0.5 mm closed/rest lip-gap limit; all presets respect the 16 mm cap", () => {
    expect(GNM_CLINICAL_CLOSED_REST_LIP_GAP_MAX_MM).toBe(0.5);
    expect(GNM_CLINICAL_TONGUE_CLEARANCE_MIN_MM).toBe(5.5);
    for (const preset of GNM_CLINICAL_EXPRESSION_PRESETS) {
      expect(preset.estimatedLipGapMm, preset.id).toBeLessThanOrEqual(GNM_MAX_OPENING_CAP_MM);
      if (preset.sealed) {
        expect(preset.estimatedLipGapMm, preset.id).toBeLessThanOrEqual(
          GNM_CLINICAL_CLOSED_REST_LIP_GAP_MAX_MM,
        );
      }
      expect(preset.openxrWeights.jaw_drop ?? 0, preset.id).toBeLessThanOrEqual(GNM_MOUTH_OPEN_CAP);
    }
  });

  it("counterweights: tampered presets fail with named issues", () => {
    const base: GnmClinicalExpressionPreset = buildGnmClinicalExpressionPreset("pain");
    const tamper = (
      patch: Partial<GnmClinicalExpressionPreset>,
    ): ReturnType<typeof validateClinicalExpressionSafety> =>
      validateClinicalExpressionSafety({ ...base, ...patch });

    // Tongue pushed well past the lower teeth.
    const tongueOut = tamper({ gnmWeights: { ...base.gnmWeights, tongue_center: 0.5 } });
    expect(tongueOut.ok).toBe(false);
    expect(tongueOut.tongueProtrusionMm).toBeGreaterThan(0);
    expect(tongueOut.issues.join(" ")).toContain("tongue");
    // Small tongue_center: no protrusion yet, but clearance drops below 5.5 mm.
    const tongueNear = tamper({ gnmWeights: { ...base.gnmWeights, tongue_center: 0.1 } });
    expect(tongueNear.ok).toBe(false);
    expect(tongueNear.tongueProtrusionMm).toBe(0);
    expect(tongueNear.tongueClearanceMm).toBeLessThan(GNM_CLINICAL_TONGUE_CLEARANCE_MIN_MM);
    expect(tongueNear.checks.tongueClearanceWithinLimit).toBe(false);
    // Tongue_center over the measured 0.2 semantic cap.
    expect(tamper({ gnmWeights: { tongue_center: 0.21 } }).checks.tongueCenterWithinCap).toBe(false);
    // Jaw over cap, and tongue_out against a shut jaw.
    expect(tamper({ openxrWeights: { ...base.openxrWeights, jaw_drop: 0.9 } }).ok).toBe(false);
    const tongueVsJaw = tamper({ openxrWeights: { tongue_out: 0.5 } });
    expect(tongueVsJaw.ok).toBe(false);
    expect(tongueVsJaw.checks.tongueWithinJawCap).toBe(false);
    // Sealed preset with a lip-parting label added blows the 0.5 mm limit.
    const closed = buildGnmClinicalExpressionPreset("closed");
    const sealedTamper = validateClinicalExpressionSafety({
      ...closed,
      gnmWeights: { surprise: 1 },
    });
    expect(sealedTamper.ok).toBe(false);
    expect(sealedTamper.estimatedLipGapMm).toBeGreaterThan(GNM_CLINICAL_CLOSED_REST_LIP_GAP_MAX_MM);
    expect(sealedTamper.checks.lipGapWithinLimit).toBe(false);
    // Regional weights must be present and bounded.
    expect(tamper({ regions: { ...base.regions, brow: 1.5 } }).ok).toBe(false);
    expect(tamper({ regions: { ...base.regions, mouth_jaw: Number.NaN } }).ok).toBe(false);
    const missingRegion: Partial<GnmClinicalExpressionPreset["regions"]> = { ...base.regions };
    delete missingRegion.eye_lid;
    expect(validateClinicalExpressionSafety({ ...base, regions: missingRegion }).ok).toBe(false);
    // Unknown names and out-of-range weights fail.
    const unknownChannelWeights: Record<string, number> = {
      ...base.openxrWeights,
      not_a_channel: 0.5,
    };
    expect(
      validateClinicalExpressionSafety({ ...base, openxrWeights: unknownChannelWeights }).ok,
    ).toBe(false);
    expect(
      validateClinicalExpressionSafety({
        ...base,
        compactWeights: { ...base.compactWeights, not_a_morph: 0.5 },
      }).ok,
    ).toBe(false);
    // Null / non-object input fails cleanly instead of throwing.
    expect(validateClinicalExpressionSafety(null).ok).toBe(false);
    expect(validateClinicalExpressionSafety(undefined).issues.length).toBeGreaterThan(0);
    // Array input fails when any member fails.
    expect(validateClinicalExpressionSafety([base, { ...base, gnmWeights: { tongue_center: 0.5 } }]).ok).toBe(
      false,
    );
  });

  it("missing gnmWeights/openxrWeights fail closed with named issues; {} values stay valid", () => {
    for (const candidate of [{}, { id: "x" }] as const) {
      const report = validateClinicalExpressionSafety(candidate);
      expect(report.ok).toBe(false);
      expect(report.issues.join(" ")).toContain("missing_gnm_weights");
      expect(report.issues.join(" ")).toContain("missing_openxr_weights");
      expect(report.checks.weightsInRange).toBe(false);
    }
    const missingOpenxr = validateClinicalExpressionSafety({ id: "x", gnmWeights: {} });
    expect(missingOpenxr.ok).toBe(false);
    expect(missingOpenxr.issues.join(" ")).toContain("missing_openxr_weights");
    const missingGnm = validateClinicalExpressionSafety({ id: "x", openxrWeights: {} });
    expect(missingGnm.ok).toBe(false);
    expect(missingGnm.issues.join(" ")).toContain("missing_gnm_weights");
    // Empty objects as the VALUE of those fields are the valid zero blend.
    const zeroBlend = validateClinicalExpressionSafety({ gnmWeights: {}, openxrWeights: {} });
    expect(zeroBlend.ok).toBe(true);
    expect(zeroBlend.issues).toEqual([]);
  });

  it("compactWeights.jaw_drop is held to GNM_MOUTH_OPEN_CAP (the runtime rig is what is driven)", () => {
    const over = validateClinicalExpressionSafety({
      gnmWeights: {},
      openxrWeights: {},
      compactWeights: { jaw_drop: 0.9 },
    });
    expect(over.ok).toBe(false);
    expect(over.checks.jawWithinCap).toBe(false);
    expect(over.issues.join(" ")).toContain("jaw_drop_over_cap");
    expect(over.issues.join(" ")).toContain("compactWeights.jaw_drop");
    const atCap = validateClinicalExpressionSafety({
      gnmWeights: {},
      openxrWeights: {},
      compactWeights: { jaw_drop: GNM_MOUTH_OPEN_CAP },
    });
    expect(atCap.ok).toBe(true);
  });

  it("sealed candidates must zero every lip-parting OpenXR channel and the compact lip/jaw channels", () => {
    const sealedJaw = validateClinicalExpressionSafety({
      sealed: true,
      gnmWeights: {},
      openxrWeights: { jaw_drop: 0.3 },
    });
    expect(sealedJaw.ok).toBe(false);
    expect(sealedJaw.checks.lipGapWithinLimit).toBe(false);
    expect(sealedJaw.issues.join(" ")).toContain("sealed_openxr_lip_parting");
    expect(sealedJaw.issues.join(" ")).toContain("jaw_drop");

    const sealedLowerLip = validateClinicalExpressionSafety({
      sealed: true,
      gnmWeights: {},
      openxrWeights: { lower_lip_depressor_l: 0.9 },
    });
    expect(sealedLowerLip.ok).toBe(false);
    expect(sealedLowerLip.checks.lipGapWithinLimit).toBe(false);

    for (const channel of GNM_LIP_PARTING_OPENXR_CHANNELS) {
      const openxrWeights: Record<string, number> = { [channel]: 0.2 };
      const report = validateClinicalExpressionSafety({ sealed: true, gnmWeights: {}, openxrWeights });
      expect(report.ok, channel).toBe(false);
      expect(report.checks.lipGapWithinLimit, channel).toBe(false);
    }

    for (const target of [
      "jaw_drop",
      "lower_lip_depress",
      "lip_stretch",
      "lip_funnel_pucker",
      "nose_wrinkle_upper_lip_raise",
    ] as const) {
      const report = validateClinicalExpressionSafety({
        sealed: true,
        gnmWeights: {},
        openxrWeights: {},
        compactWeights: { [target]: 0.1 },
      });
      expect(report.ok, target).toBe(false);
      expect(report.checks.lipGapWithinLimit, target).toBe(false);
      expect(report.issues.join(" "), target).toContain("sealed_compact_lip_parting");
    }

    const sealedZero = validateClinicalExpressionSafety({
      sealed: true,
      gnmWeights: {},
      openxrWeights: {},
      compactWeights: { jaw_drop: 0, lip_press: 0.9 },
    });
    expect(sealedZero.ok).toBe(true);
  });

  it("sealed detection is shared: sealed:false and canonicalName-only rest/closed still get the 0.5 mm limit", () => {
    const candidates = [
      { sealed: false, canonicalViseme: "closed", gnmWeights: { surprise: 1 }, openxrWeights: {} },
      { sealed: false, canonicalViseme: "rest", gnmWeights: { surprise: 1 }, openxrWeights: {} },
      { kind: "viseme", canonicalName: "closed", gnmWeights: { surprise: 1 }, openxrWeights: {} },
      { canonicalName: "closed", gnmWeights: { surprise: 1 }, openxrWeights: {} },
      { kind: "viseme", name: "closed", sealed: false, gnmWeights: { surprise: 1 }, openxrWeights: {} },
      { kind: "viseme", canonicalViseme: "closed", gnmWeights: { surprise: 1 }, openxrWeights: {} },
    ] as const;
    for (const candidate of candidates) {
      const report = validateClinicalExpressionSafety(candidate);
      expect(report.sealed, JSON.stringify(candidate)).toBe(true);
      expect(report.lipGapLimitMm, JSON.stringify(candidate)).toBe(
        GNM_CLINICAL_CLOSED_REST_LIP_GAP_MAX_MM,
      );
      expect(report.ok, JSON.stringify(candidate)).toBe(false);
      expect(report.checks.lipGapWithinLimit, JSON.stringify(candidate)).toBe(false);
    }
    // The budget builder uses the same detection for its closed/rest check.
    for (const candidate of [
      { sealed: false, canonicalViseme: "closed", gnmWeights: { surprise: 1 }, openxrWeights: {} },
      { kind: "viseme", canonicalName: "closed", gnmWeights: { surprise: 1 }, openxrWeights: {} },
    ] as const) {
      const budget = buildCompactWebXrMorphBudget({ presets: [candidate] });
      expect(budget.checks.closedRestLipGapWithinLimit).toBe(false);
      expect(budget.ok).toBe(false);
    }
  });

  it("any nonzero tongue OpenXR driver fails tongueProtrusionZero, even within the jaw-relative cap", () => {
    for (const channel of ["tongue_out", "tongue_left", "tongue_right", "tongue_up", "tongue_down"] as const) {
      const openxrWeights: Record<string, number> = { jaw_drop: GNM_MOUTH_OPEN_CAP, [channel]: 0.1 };
      const report = validateClinicalExpressionSafety({ gnmWeights: {}, openxrWeights });
      expect(report.ok, channel).toBe(false);
      expect(report.checks.tongueProtrusionZero, channel).toBe(false);
      expect(report.issues.join(" "), channel).toContain("tongue_protrusion_past_lower_teeth");
    }
    const allZero = validateClinicalExpressionSafety({
      gnmWeights: {},
      openxrWeights: { jaw_drop: GNM_MOUTH_OPEN_CAP },
    });
    expect(allZero.checks.tongueProtrusionZero).toBe(true);
    expect(allZero.ok).toBe(true);
  });

  it("reports expose only the canonical fields (no d47ab3f alias fields or wrappers)", () => {
    const report = validateClinicalExpressionSafety(buildGnmClinicalExpressionPreset("pain"));
    expect(report).not.toHaveProperty("valid");
    expect(report).not.toHaveProperty("passed");
    expect(report).not.toHaveProperty("violations");
    const budget = buildCompactWebXrMorphBudget();
    expect(budget).not.toHaveProperty("valid");
    expect(budget).not.toHaveProperty("withinBudget");
    expect(budget).not.toHaveProperty("estimatedGlbMorphDeltaMb");
    expect(budget).not.toHaveProperty("estimatedGlbMorphDeltaBytes");
    expect(budget).not.toHaveProperty("minTongueClearanceMm");
    expect(budget.estimatedMorphDeltaBytes).toBeGreaterThan(0);
    expect(budget.estimatedMorphDeltaMb).toBeCloseTo(budget.estimatedMorphDeltaBytes / 1_000_000, 10);
    expect(budget.tongueClearanceMm).toBeGreaterThanOrEqual(GNM_CLINICAL_TONGUE_CLEARANCE_MIN_MM);
    // The regionalWeights candidate alias is gone: it is no longer read.
    const withAlias = {
      gnmWeights: {},
      openxrWeights: {},
      regionalWeights: { brow: 2, eye_lid: 0, cheek_nasolabial: 0, mouth_jaw: 0 },
    } as unknown as Parameters<typeof validateClinicalExpressionSafety>[0];
    expect(validateClinicalExpressionSafety(withAlias).ok).toBe(true);
  });

  it("tongue estimators interpolate the measured neutral-to-tongue_center anchors", () => {
    expect(GNM_TONGUE_FRONT_NEUTRAL_MM).toBe(-5.9);
    expect(GNM_TONGUE_FRONT_AT_TONGUE_CENTER_1_MM).toBe(17.3);
    expect(estimateGnmTongueFrontMm({})).toBeCloseTo(-5.9, 10);
    expect(estimateGnmTongueFrontMm({ tongue_center: 1 })).toBeCloseTo(17.3, 10);
    expect(estimateGnmTongueClearanceMm({})).toBeCloseTo(5.9, 10);
    expect(estimateGnmTongueProtrusionMm({})).toBe(0);
    expect(estimateGnmTongueProtrusionMm({ tongue_center: 1 })).toBeCloseTo(17.3, 10);
    expect(estimateGnmTongueFrontMm({ tongue_center: Number.NaN })).toBeCloseTo(-5.9, 10);
    expect(estimateGnmTongueFrontMm({ tongue_center: 0.2 })).toBeLessThan(0);
  });
});

describe("buildCompactWebXrMorphBudget", () => {
  it("matches the shared 16-target contract 1:1 (exact length, exact names, 0 dropped)", () => {
    // The ONE shared contract also used as GNM_EXPRESSION_CHANNELS in
    // @openclinxr/xr-dialogue's gnm-expression-runtime (asserted there
    // against this same literal), so both lists are pinned to it.
    const CANONICAL_SHARED_CONTRACT = [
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
    expect(GNM_COMPACT_WEBXR_MORPH_TARGETS).toHaveLength(16);
    expect([...GNM_COMPACT_WEBXR_MORPH_TARGETS]).toEqual([...CANONICAL_SHARED_CONTRACT]);
    expect(new Set(GNM_COMPACT_WEBXR_MORPH_TARGETS).size).toBe(16);
    const dropped = CANONICAL_SHARED_CONTRACT.filter(
      (target) => !(GNM_COMPACT_WEBXR_MORPH_TARGETS as readonly string[]).includes(target),
    );
    expect(dropped).toEqual([]);
    expect(GNM_COMPACT_WEBXR_MORPH_TARGETS.some((target) => /tongue/u.test(target))).toBe(false);
  });

  it("exports the 16-target budget contract and reference anchors", () => {
    expect(GNM_COMPACT_WEBXR_MAX_RUNTIME_MORPH_TARGETS).toBe(16);
    expect(GNM_COMPACT_WEBXR_MORPH_TARGETS).toHaveLength(16);
    expect(new Set(GNM_COMPACT_WEBXR_MORPH_TARGETS).size).toBe(16);
    expect(GNM_COMPACT_WEBXR_REFERENCE_52_MORPH_MB).toBe(11.12);
    expect(GNM_COMPACT_WEBXR_REFERENCE_383_PCA_MB).toBe(81.91);
    expect(GNM_COMPACT_WEBXR_BYTES_PER_MORPH_DELTA).toBe(Math.round((11.12 * 1_000_000) / 52));
    // The second reference implies the same per-morph size (within rounding).
    expect((GNM_COMPACT_WEBXR_BYTES_PER_MORPH_DELTA * 383) / 1_000_000).toBeCloseTo(81.91, 1);
  });

  it("default catalog budget: <=16 morphs, size well under both references, safety invariants hold", () => {
    const budget = buildCompactWebXrMorphBudget();
    expect(budget.ok).toBe(true);
    expect(budget.presetCount).toBe(14);
    expect(budget.morphTargetCount).toBeLessThanOrEqual(GNM_COMPACT_WEBXR_MAX_RUNTIME_MORPH_TARGETS);
    expect(budget.morphTargetCount).toBe(16);
    expect(budget.morphTargets).toEqual([...GNM_COMPACT_WEBXR_MORPH_TARGETS]);
    expect(budget.maxRuntimeMorphTargets).toBe(16);
    expect(budget.estimatedMorphDeltaBytes).toBe(
      budget.morphTargetCount * GNM_COMPACT_WEBXR_BYTES_PER_MORPH_DELTA,
    );
    expect(budget.estimatedMorphDeltaMb).toBeCloseTo(budget.estimatedMorphDeltaBytes / 1_000_000, 10);
    expect(budget.estimatedMorphDeltaMb).toBeLessThan(GNM_COMPACT_WEBXR_REFERENCE_52_MORPH_MB);
    expect(budget.estimatedMorphDeltaMb).toBeLessThan(GNM_COMPACT_WEBXR_REFERENCE_383_PCA_MB);
    expect(budget.fractionOf52MorphReference).toBeLessThan(0.35);
    expect(budget.fractionOf383PcaReference).toBeLessThan(0.05);
    expect(budget.closedRestLipGapMm).toBeLessThanOrEqual(GNM_CLINICAL_CLOSED_REST_LIP_GAP_MAX_MM);
    expect(budget.tongueClearanceMm).toBeGreaterThanOrEqual(GNM_CLINICAL_TONGUE_CLEARANCE_MIN_MM);
    expect(budget.checks).toEqual({
      hasContent: true,
      morphCountWithinCap: true,
      estimatedSizeWithin52MorphReference: true,
      estimatedSizeWithin383PcaReference: true,
      closedRestLipGapWithinLimit: true,
      tongueClearanceWithinLimit: true,
      allPresetsSafe: true,
    });
    expect(buildCompactWebXrMorphBudget([...GNM_CLINICAL_EXPRESSION_PRESETS])).toEqual(budget);
  });

  it("per-preset compact weights fold the 68-channel vocabulary into the 16 targets", () => {
    const knownMorphs = new Set<string>(GNM_COMPACT_WEBXR_MORPH_TARGETS);
    for (const preset of GNM_CLINICAL_EXPRESSION_PRESETS) {
      expect(preset.morphTargetCount, preset.id).toBeLessThanOrEqual(
        GNM_COMPACT_WEBXR_MAX_RUNTIME_MORPH_TARGETS,
      );
      expect(preset.morphTargetCount, preset.id).toBe(Object.keys(preset.compactWeights).length);
      for (const [name, value] of Object.entries(preset.compactWeights)) {
        expect(knownMorphs.has(name), `${preset.id}:${name}`).toBe(true);
        expect(value ?? -1, `${preset.id}:${name}`).toBeGreaterThanOrEqual(0);
        expect(value ?? 2, `${preset.id}:${name}`).toBeLessThanOrEqual(1);
      }
    }
    const byId = new Map(GNM_CLINICAL_EXPRESSION_PRESETS.map((preset) => [preset.id, preset]));
    expect(byId.get("emotion:pain")?.compactWeights.eyes_close).toBe(0.55);
    expect(byId.get("emotion:pain")?.compactWeights.nose_wrinkle_upper_lip_raise).toBe(0.8);
    expect(byId.get("emotion:happy")?.compactWeights.lip_corner_pull).toBe(0.85);
    expect(byId.get("viseme:open")?.compactWeights.jaw_drop).toBe(0.3);
    expect(byId.get("viseme:closed")?.compactWeights.lip_press).toBe(0.9);
    expect(byId.get("emotion:surprised")?.compactWeights.upper_lid_raise).toBe(0.8);
    // No tongue morph exists in the compact rig at all.
    expect(GNM_COMPACT_WEBXR_MORPH_TARGETS.some((target) => target.startsWith("tongue"))).toBe(false);
  });

  it("over-budget and unsafe inputs are reported, not thrown", () => {
    const overCount = buildCompactWebXrMorphBudget({
      presets: [...GNM_CLINICAL_EXPRESSION_PRESETS],
      extraMorphTargets: ["one_morph_too_many"],
    });
    expect(overCount.ok).toBe(false);
    expect(overCount.morphTargetCount).toBe(17);
    expect(overCount.checks.morphCountWithinCap).toBe(false);

    const overSize = buildCompactWebXrMorphBudget({ bytesPerMorphDelta: 1_000_000 });
    expect(overSize.ok).toBe(false);
    expect(overSize.morphTargetCount).toBe(16);
    expect(overSize.checks.estimatedSizeWithin52MorphReference).toBe(false);

    const unsafe = buildCompactWebXrMorphBudget({
      presets: [{ gnmWeights: { tongue_center: 0.5 }, openxrWeights: {} }],
    });
    expect(unsafe.ok).toBe(false);
    expect(unsafe.checks.allPresetsSafe).toBe(false);
    expect(unsafe.checks.tongueClearanceWithinLimit).toBe(false);

    const sealedUnsafe = buildCompactWebXrMorphBudget({
      presets: [{ sealed: true, gnmWeights: { surprise: 1 }, openxrWeights: {} }],
    });
    expect(sealedUnsafe.ok).toBe(false);
    expect(sealedUnsafe.checks.closedRestLipGapWithinLimit).toBe(false);

    const empty = buildCompactWebXrMorphBudget({ presets: [] });
    expect(empty.ok).toBe(false);
    expect(empty.checks.hasContent).toBe(false);
    expect(empty.morphTargetCount).toBe(0);
    expect(empty.estimatedMorphDeltaBytes).toBe(0);
    expect(empty.presetCount).toBe(0);

    const emptyArray = buildCompactWebXrMorphBudget([]);
    expect(emptyArray.ok).toBe(false);
    expect(emptyArray.checks.hasContent).toBe(false);

    // A morph-targets-only call with presets [] stays allowed.
    const morphOnly = buildCompactWebXrMorphBudget({ presets: [], morphTargets: ["jaw_drop"] });
    expect(morphOnly.ok).toBe(true);
    expect(morphOnly.checks.hasContent).toBe(true);
    expect(morphOnly.morphTargetCount).toBe(1);
    expect(morphOnly.presetCount).toBe(0);
  });

  it("maxRuntimeMorphTargets may only be lowered: raising it past 16 does not lift the cap", () => {
    const raised = buildCompactWebXrMorphBudget({
      presets: [...GNM_CLINICAL_EXPRESSION_PRESETS],
      extraMorphTargets: ["one_morph_too_many"],
      maxRuntimeMorphTargets: 100,
    });
    expect(raised.maxRuntimeMorphTargets).toBe(GNM_COMPACT_WEBXR_MAX_RUNTIME_MORPH_TARGETS);
    expect(raised.morphTargetCount).toBe(17);
    expect(raised.checks.morphCountWithinCap).toBe(false);
    expect(raised.ok).toBe(false);

    const lowered = buildCompactWebXrMorphBudget({ maxRuntimeMorphTargets: 4 });
    expect(lowered.maxRuntimeMorphTargets).toBe(4);
    expect(lowered.checks.morphCountWithinCap).toBe(false);
    expect(lowered.ok).toBe(false);
  });
});
