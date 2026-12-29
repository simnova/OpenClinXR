import { describe, expect, it } from "vitest";
import {
  applyGnmExpressionWeightsToAnnyFace,
  hasAnnyMpfbFaceMorphs,
} from "@xr-dialogue-lib/gnm-runtime";

/** Observed weights through the published apply path (one jaw target per run, merged). */
function resolveAnnyMpfbWeightsFromGnm(
  input: Parameters<typeof applyGnmExpressionWeightsToAnnyFace>[2],
): Record<string, number> {
  const record: Record<string, number> = {};
  for (const jaw of ["mouth-open", "openclinxr_mouth_open", "viseme_aa"]) {
    const keys = EXPECTED_RESOLVE_KEYS.filter(
      (key) => !["mouth-open", "openclinxr_mouth_open", "viseme_aa"].includes(key) || key === jaw,
    );
    const dict = Object.fromEntries(keys.map((key, index) => [key, index]));
    const influences = keys.map(() => 0);
    applyGnmExpressionWeightsToAnnyFace(dict, influences, input);
    keys.forEach((key, index) => {
      record[key] = influences[index] ?? 0;
    });
  }
  return record;
}
import { GNM_EXPRESSION_CHANNELS } from "@xr-dialogue-lib/gnm-runtime";
import { MOUTH_OPEN_CAP } from "@xr-dialogue-lib/viseme-core";

const BODY_TARGETS = [
  "eye-left-closure",
  "eye-left-opened-up",
  "eye-left-slit",
  "eye-right-closure",
  "eye-right-opened-up",
  "eye-right-slit",
  "eyebrows-left-down",
  "eyebrows-left-extern-up",
  "eyebrows-left-inner-up",
  "eyebrows-left-up",
  "eyebrows-right-down",
  "eyebrows-right-extern-up",
  "eyebrows-right-inner-up",
  "eyebrows-right-up",
  "mouth-compression",
  "mouth-corner-puller",
  "mouth-depression-retraction",
  "mouth-depression-retraction.001",
  "mouth-elevation",
  "mouth-eversion",
  "mouth-open",
  "mouth-parling",
  "mouth-part-later",
  "mouth-protusion",
  "mouth-pursing",
  "mouth-retraction",
  "mouth-upward-retraction",
  "neck-platysma",
  "nose-compression-uncompress",
  "nose-depression",
  "nose-left-dilatation",
  "nose-left-elevation",
  "viseme_aa",
  "viseme_CH",
  "viseme_DD",
  "viseme_E",
  "viseme_FF",
  "viseme_I",
  "viseme_kk",
  "viseme_nn",
  "viseme_O",
  "viseme_PP",
  "viseme_RR",
  "viseme_sil",
  "viseme_SS",
  "viseme_TH",
  "viseme_U",
] as const;

const EXPECTED_ANNY_TARGETS = [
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
] as const;

const EXPECTED_RESOLVE_KEYS = [...EXPECTED_ANNY_TARGETS, "openclinxr_mouth_open"] as const;

const UNMAPPED_BODY_TARGETS = [
  "mouth-parling",
  "nose-depression",
  "nose-left-dilatation",
  "viseme_CH",
  "viseme_DD",
  "viseme_E",
  "viseme_FF",
  "viseme_I",
  "viseme_kk",
  "viseme_nn",
  "viseme_O",
  "viseme_PP",
  "viseme_RR",
  "viseme_sil",
  "viseme_SS",
  "viseme_TH",
  "viseme_U",
] as const;

const SINGLE_CHANNEL_CASES: readonly {
  channel: string;
  expected: Record<string, number>;
}[] = [
  {
    channel: "brow_inner_raise",
    expected: { "eyebrows-left-inner-up": 0.7, "eyebrows-right-inner-up": 0.7 },
  },
  {
    channel: "brow_outer_raise",
    expected: {
      "eyebrows-left-extern-up": 1,
      "eyebrows-right-extern-up": 1,
      "eyebrows-left-up": 0.6,
      "eyebrows-right-up": 0.6,
    },
  },
  {
    channel: "brow_lower",
    expected: { "eyebrows-left-down": 0.6, "eyebrows-right-down": 0.6 },
  },
  {
    channel: "upper_lid_raise",
    expected: { "eye-left-opened-up": 1, "eye-right-opened-up": 1 },
  },
  {
    channel: "lid_tighten",
    expected: { "eye-left-slit": 0.5, "eye-right-slit": 0.5 },
  },
  {
    channel: "eyes_close",
    expected: { "eye-left-closure": 1, "eye-right-closure": 1 },
  },
  {
    channel: "cheek_raise",
    expected: {
      "eye-left-slit": 0.25,
      "eye-right-slit": 0.25,
      "mouth-upward-retraction": 0.35,
    },
  },
  {
    channel: "nose_wrinkle_upper_lip_raise",
    expected: {
      "nose-compression-uncompress": 0.45,
      "mouth-elevation": 0.22,
    },
  },
  {
    channel: "lip_corner_pull",
    expected: { "mouth-corner-puller": 0.7 },
  },
  {
    channel: "lip_corner_depress",
    expected: {
      "mouth-depression-retraction": 0.45,
    },
  },
  {
    channel: "lip_press",
    expected: { "mouth-compression": 1 },
  },
  {
    channel: "lip_funnel_pucker",
    expected: { "mouth-pursing": 0.5, "mouth-protusion": 0.35 },
  },
  {
    channel: "jaw_drop",
    expected: {
      "mouth-open": 0.3,
      viseme_aa: 0.65 * 0.3,
      openclinxr_mouth_open: 0.3,
    },
  },
  {
    channel: "lower_lip_depress",
    expected: { "mouth-eversion": 0.22, "mouth-part-later": 0.18 },
  },
  {
    channel: "lip_stretch",
    expected: { "mouth-retraction": 0.75 },
  },
  {
    channel: "chin_raise",
    expected: { "mouth-elevation": 0.25, "neck-platysma": 0.35 },
  },
];

function weightValue(weights: Record<string, number>, key: string): number {
  return weights[key]!;
}

function nonZeroWeights(weights: Record<string, number>): Record<string, number> {
  return Object.fromEntries(Object.entries(weights).filter(([, value]) => value !== 0));
}

function expectAllFiniteInRange(weights: Record<string, number>): void {
  for (const [key, value] of Object.entries(weights)) {
    expect(Number.isFinite(value), key).toBe(true);
    expect(value, key).toBeGreaterThanOrEqual(0);
    expect(value, key).toBeLessThanOrEqual(1);
  }
}

function meshFor(names: readonly string[], fill = 0.123) {
  const dict: Record<string, number> = {};
  names.forEach((name, index) => {
    dict[name] = index;
  });
  return { dict, influences: names.map(() => fill) };
}

function bodyMesh(fill = 0.123) {
  return meshFor(BODY_TARGETS, fill);
}

function at(
  dict: Record<string, number>,
  influences: number[] | Float32Array,
  name: string,
): number {
  return influences[dict[name]!]!;
}

describe("ANNY_MPFB_FACE_MORPH_TARGETS", () => {
  it("lists every exported target in the 47-name body list, with no duplicates and no openclinxr entry", () => {
    expect(BODY_TARGETS.length).toBe(47);
    expect(EXPECTED_ANNY_TARGETS.length).toBe(30);
    expect(new Set(EXPECTED_ANNY_TARGETS).size).toBe(EXPECTED_ANNY_TARGETS.length);
    expect(EXPECTED_ANNY_TARGETS).not.toContain("openclinxr_mouth_open");
    for (const target of EXPECTED_ANNY_TARGETS) {
      expect(BODY_TARGETS, target).toContain(target);
    }
    expect(hasAnnyMpfbFaceMorphs(Object.fromEntries(EXPECTED_ANNY_TARGETS.map((target, index) => [target, index])))).toBe(true);
  });
});

describe("resolveAnnyMpfbWeightsFromGnm single channels", () => {
  it("covers each of the 16 GNM channels alone at 1 with the exact non-zero outputs", () => {
    expect(SINGLE_CHANNEL_CASES.length).toBe(16);
    expect(SINGLE_CHANNEL_CASES.map((testCase) => testCase.channel).sort()).toEqual(
      [...GNM_EXPRESSION_CHANNELS].sort(),
    );
    for (const { channel, expected } of SINGLE_CHANNEL_CASES) {
      const weights = resolveAnnyMpfbWeightsFromGnm({ [channel]: 1 });
      expect(Object.keys(weights).sort(), channel).toEqual([...EXPECTED_RESOLVE_KEYS].sort());
      expect(nonZeroWeights(weights), channel).toEqual(expected);
      expectAllFiniteInRange(weights);
    }
  });

  it("returns all 31 keys at zero for empty input", () => {
    const weights = resolveAnnyMpfbWeightsFromGnm({});
    expect(Object.keys(weights).sort()).toEqual([...EXPECTED_RESOLVE_KEYS].sort());
    expect(weights).toEqual(Object.fromEntries(EXPECTED_RESOLVE_KEYS.map((key) => [key, 0])));
  });
});

describe("resolveAnnyMpfbWeightsFromGnm antagonists", () => {
  it("damps inner/outer brow raise by brow_lower and scales brow down by 0.6", () => {
    const weights = resolveAnnyMpfbWeightsFromGnm({
      brow_inner_raise: 0.8,
      brow_outer_raise: 0.6,
      brow_lower: 0.5,
    });
    // 1 - 0.35 * 0.5 = 0.825; inner 0.7*0.8*0.825, outer 0.6*0.825, up 0.6*outer, down 0.6*0.5.
    expect(weights["eyebrows-left-inner-up"]).toBeCloseTo(0.462, 12);
    expect(weights["eyebrows-right-inner-up"]).toBeCloseTo(0.462, 12);
    expect(weights["eyebrows-left-extern-up"]).toBeCloseTo(0.495, 12);
    expect(weights["eyebrows-right-extern-up"]).toBeCloseTo(0.495, 12);
    expect(weights["eyebrows-left-up"]).toBeCloseTo(0.297, 12);
    expect(weights["eyebrows-right-up"]).toBeCloseTo(0.297, 12);
    expect(weights["eyebrows-left-down"]).toBe(0.3);
    expect(weights["eyebrows-right-down"]).toBe(0.3);
  });

  it("opposes lip corner pull and depress in both directions with both sides active", () => {
    const pullDominant = resolveAnnyMpfbWeightsFromGnm({
      lip_corner_pull: 0.9,
      lip_corner_depress: 0.4,
    });
    expect(pullDominant["mouth-corner-puller"]).toBeCloseTo(0.49, 12);
    expect(pullDominant["mouth-depression-retraction"]).toBe(0);
    expect(pullDominant["mouth-depression-retraction.001"]).toBe(0);

    const depressDominant = resolveAnnyMpfbWeightsFromGnm({
      lip_corner_pull: 0.4,
      lip_corner_depress: 0.9,
    });
    expect(depressDominant["mouth-corner-puller"]).toBe(0);
    expect(depressDominant["mouth-depression-retraction"]).toBeCloseTo(0.315, 12);
    expect(depressDominant["mouth-depression-retraction.001"]).toBe(0);
  });

  it("damps lid opening by eyes_close with both sides active", () => {
    const weights = resolveAnnyMpfbWeightsFromGnm({ upper_lid_raise: 0.8, eyes_close: 0.25 });
    expect(weights["eye-left-opened-up"]).toBeCloseTo(0.6, 12);
    expect(weights["eye-right-opened-up"]).toBeCloseTo(0.6, 12);
    expect(weights["eye-left-closure"]).toBe(0.1125);
    expect(weights["eye-right-closure"]).toBe(0.1125);
    expect(weights["eye-left-slit"]).toBe(0);
  });

  it("drives slit from the max of 0.5*lid_tighten and 0.25*cheek_raise, damped by eyes_close", () => {
    const lidDominant = resolveAnnyMpfbWeightsFromGnm({
      lid_tighten: 0.3,
      cheek_raise: 0.4,
      eyes_close: 0.2,
    });
    // max(0.5*0.3=0.15, 0.25*0.4=0.1) * (1-0.2) = 0.12
    expect(lidDominant["eye-left-slit"]).toBeCloseTo(0.12, 12);
    expect(lidDominant["eye-right-slit"]).toBeCloseTo(0.12, 12);

    const cheekDominant = resolveAnnyMpfbWeightsFromGnm({
      lid_tighten: 0.1,
      cheek_raise: 1,
      eyes_close: 0.2,
    });
    // max(0.5*0.1=0.05, 0.25) * 0.8 = 0.2
    expect(cheekDominant["eye-left-slit"]).toBeCloseTo(0.2, 12);
    expect(cheekDominant["eye-right-slit"]).toBeCloseTo(0.2, 12);
  });

  it("makes slit 0 when eyes_close is 1 even with lid_tighten and cheek_raise at 1", () => {
    const weights = resolveAnnyMpfbWeightsFromGnm({
      upper_lid_raise: 1,
      lid_tighten: 1,
      cheek_raise: 1,
      eyes_close: 1,
    });
    expect(weights["eye-left-slit"]).toBe(0);
    expect(weights["eye-right-slit"]).toBe(0);
    expect(weights["eye-left-opened-up"]).toBe(0);
    expect(weights["eye-left-closure"]).toBe(1);
    expect(weights["eye-right-closure"]).toBe(1);
  });
});

describe("resolveAnnyMpfbWeightsFromGnm closure curve and pain-like pose", () => {
  it("maps eyes_close through the squint-to-blink closure curve", () => {
    const cases = [
      [0, 0],
      [0.473, 0.21285],
      [0.8, 0.36],
      [0.9, 0.68],
    ] as const;
    for (const [eyesClose, expected] of cases) {
      const weights = resolveAnnyMpfbWeightsFromGnm({ eyes_close: eyesClose });
      expect(weights["eye-left-closure"], `eyes_close ${eyesClose}`).toBeCloseTo(expected, 12);
      expect(weights["eye-right-closure"], `eyes_close ${eyesClose}`).toBeCloseTo(expected, 12);
      expect(weights["eye-left-closure"]).toBe(weights["eye-right-closure"]);
    }

    const full = resolveAnnyMpfbWeightsFromGnm({ eyes_close: 1 });
    expect(full["eye-left-closure"]).toBe(1);
    expect(full["eye-right-closure"]).toBe(1);
    expect(full["eye-left-closure"]).toBe(full["eye-right-closure"]);

    let previousClosure = 0;
    for (let step = 0; step <= 100; step += 1) {
      const eyesClose = step / 100;
      const weights = resolveAnnyMpfbWeightsFromGnm({ eyes_close: eyesClose });
      const closure = weights["eye-left-closure"]!;
      expect(closure, `eyes_close ${eyesClose}`).toBeGreaterThanOrEqual(previousClosure);
      expect(weights["eye-right-closure"]).toBe(closure);
      previousClosure = closure;
    }

    const belowBreak = resolveAnnyMpfbWeightsFromGnm({ eyes_close: 0.8 - 1e-9 });
    const atBreak = resolveAnnyMpfbWeightsFromGnm({ eyes_close: 0.8 });
    expect(
      Math.abs(belowBreak["eye-left-closure"]! - atBreak["eye-left-closure"]!),
    ).toBeLessThan(1e-6);
  });

  it("maps a pain-like pose with lowered gains", () => {
    const weights = resolveAnnyMpfbWeightsFromGnm({
      brow_lower: 1,
      lid_tighten: 1,
      eyes_close: 0.473,
      nose_wrinkle_upper_lip_raise: 1,
      lip_corner_depress: 1,
      lower_lip_depress: 1,
      jaw_drop: 0.187,
    });
    expect(weights["eye-left-closure"]).toBeCloseTo(0.21285, 12);
    expect(weights["eye-right-closure"]).toBeCloseTo(0.21285, 12);
    expect(weights["eye-left-slit"]).toBeCloseTo(0.2635, 12);
    expect(weights["eye-right-slit"]).toBeCloseTo(0.2635, 12);
    expect(weights["eyebrows-left-down"]).toBeCloseTo(0.6, 12);
    expect(weights["eyebrows-right-down"]).toBeCloseTo(0.6, 12);
    expect(weights["mouth-open"]).toBe(0.187);
    expect(weights["mouth-depression-retraction"]).toBeCloseTo(0.45, 12);
    expect(weights["mouth-eversion"]).toBeCloseTo(0.22, 12);
    expect(weights["mouth-part-later"]).toBeCloseTo(0.18, 12);
    expect(weights["mouth-elevation"]).toBeCloseTo(0.22, 12);
    expect(weights["nose-compression-uncompress"]).toBeCloseTo(0.45, 12);
    expect(weights["mouth-depression-retraction.001"]).toBe(0);
    expect(weights["nose-left-elevation"]).toBe(0);
  });
});

describe("resolveAnnyMpfbWeightsFromGnm sanitization", () => {
  it("returns finite in-range values with jaw <= cap for NaN, +-Infinity, negative, 5, all-ones, unknown keys, and null input", () => {
    const messy = resolveAnnyMpfbWeightsFromGnm({
      brow_lower: Number.NaN,
      jaw_drop: Number.POSITIVE_INFINITY,
      lip_press: Number.NEGATIVE_INFINITY,
      chin_raise: -0.5,
      brow_inner_raise: 5,
    });
    expectAllFiniteInRange(messy);
    expect(messy["eyebrows-left-down"]).toBe(0);
    expect(messy["mouth-open"]).toBe(0);
    expect(weightValue(messy, "openclinxr_mouth_open")).toBe(0);
    expect(messy["mouth-compression"]).toBe(0);
    expect(messy["neck-platysma"]).toBe(0);
    expect(messy["eyebrows-left-inner-up"]).toBe(0.7);

    expect(resolveAnnyMpfbWeightsFromGnm({ brow_lower: 5 })["eyebrows-left-down"]).toBe(0.6);
    expect(resolveAnnyMpfbWeightsFromGnm({ jaw_drop: 5 })["mouth-open"]).toBe(0.3);
    expect(weightValue(resolveAnnyMpfbWeightsFromGnm({ jaw_drop: 5 }), "viseme_aa")).toBe(0.65 * 0.3);
    expect(resolveAnnyMpfbWeightsFromGnm({ jaw_drop: -2 })["mouth-open"]).toBe(0);
    expect(resolveAnnyMpfbWeightsFromGnm({ brow_lower: -2 })["eyebrows-left-down"]).toBe(0);

    const allOnes = resolveAnnyMpfbWeightsFromGnm({
      brow_inner_raise: 1,
      brow_outer_raise: 1,
      brow_lower: 1,
      upper_lid_raise: 1,
      lid_tighten: 1,
      eyes_close: 1,
      cheek_raise: 1,
      nose_wrinkle_upper_lip_raise: 1,
      lip_corner_pull: 1,
      lip_corner_depress: 1,
      lip_press: 1,
      lip_funnel_pucker: 1,
      jaw_drop: 1,
      lower_lip_depress: 1,
      lip_stretch: 1,
      chin_raise: 1,
    });
    expectAllFiniteInRange(allOnes);
    expect(allOnes["mouth-open"]).toBeLessThanOrEqual(0.3);
    expect(allOnes["eyebrows-left-inner-up"]).toBeCloseTo(0.455, 12);
    expect(allOnes["eye-left-slit"]).toBe(0);
    expect(allOnes["mouth-corner-puller"]).toBeCloseTo(0.35, 12);
    expect(allOnes["mouth-elevation"]).toBeCloseTo(0.25, 12);
    expect(allOnes["mouth-open"]).toBe(0.3);
    expect(weightValue(allOnes, "viseme_aa")).toBe(0.65 * 0.3);

    const unknown = resolveAnnyMpfbWeightsFromGnm({
      unknown_channel: 1,
      jawDrop: 1,
      tongueOut: 1,
      brow_lower: 0.25,
    });
    expect(Object.keys(unknown).sort()).toEqual([...EXPECTED_RESOLVE_KEYS].sort());
    expect(Object.hasOwn(unknown, "unknown_channel")).toBe(false);
    expect(unknown["eyebrows-left-down"]).toBe(0.15);
    expect(unknown["mouth-open"]).toBe(0);
    expectAllFiniteInRange(unknown);

    const fromNull = resolveAnnyMpfbWeightsFromGnm(null);
    expect(Object.keys(fromNull).sort()).toEqual([...EXPECTED_RESOLVE_KEYS].sort());
    expect(Object.values(fromNull).every((value) => value === 0)).toBe(true);
    const fromUndefined = resolveAnnyMpfbWeightsFromGnm(undefined);
    expect(Object.values(fromUndefined).every((value) => value === 0)).toBe(true);
  });

  it("treats non-number channel values as 0", () => {
    const messy = { brow_lower: "0.9", jaw_drop: true, lip_press: null } as unknown as Record<
      string,
      number
    >;
    const weights = resolveAnnyMpfbWeightsFromGnm(messy);
    expect(weights["eyebrows-left-down"]).toBe(0);
    expect(weights["mouth-open"]).toBe(0);
    expect(weights["mouth-compression"]).toBe(0);
    expectAllFiniteInRange(weights);
  });

  it("never mutates input and reads channels as own properties only", () => {
    const input = Object.freeze({ brow_lower: 0.5, jaw_drop: 1, unknown: 3 });
    const weights = resolveAnnyMpfbWeightsFromGnm(input);
    expect(input).toEqual({ brow_lower: 0.5, jaw_drop: 1, unknown: 3 });
    expect(weights["eyebrows-left-down"]).toBe(0.3);
    expect(weights["mouth-open"]).toBe(0.3);

    const inherited = Object.create({ brow_lower: 1, jaw_drop: 1 }) as Record<string, number>;
    const fromInherited = resolveAnnyMpfbWeightsFromGnm(inherited);
    expect(Object.values(fromInherited).every((value) => value === 0)).toBe(true);
  });
});

describe("hasAnnyMpfbFaceMorphs", () => {
  it("is true for body, eyelash/eye-only, teeth-only, and legacy-only dictionaries", () => {
    expect(hasAnnyMpfbFaceMorphs(bodyMesh().dict)).toBe(true);
    expect(hasAnnyMpfbFaceMorphs(meshFor(["eye-left-closure", "eye-right-opened-up"]).dict)).toBe(
      true,
    );
    expect(
      hasAnnyMpfbFaceMorphs(
        meshFor(["viseme_aa", "viseme_E", "viseme_I", "viseme_O", "viseme_U", "viseme_FF", "viseme_PP"])
          .dict,
      ),
    ).toBe(true);
    expect(hasAnnyMpfbFaceMorphs(meshFor(["openclinxr_mouth_open"]).dict)).toBe(true);
    expect(hasAnnyMpfbFaceMorphs({ "mouth-open": Number.NaN })).toBe(true);
  });

  it("is false for null, undefined, {}, whole-body-only names, unmapped-viseme-only, and inherited keys", () => {
    expect(hasAnnyMpfbFaceMorphs(null)).toBe(false);
    expect(hasAnnyMpfbFaceMorphs(undefined)).toBe(false);
    expect(hasAnnyMpfbFaceMorphs({})).toBe(false);
    expect(
      hasAnnyMpfbFaceMorphs({
        "mouth-parling": 0,
        "nose-depression": 1,
        "nose-left-dilatation": 2,
        viseme_CH: 3,
        viseme_sil: 4,
      }),
    ).toBe(false);
    expect(
      hasAnnyMpfbFaceMorphs({ viseme_E: 0, viseme_I: 1, viseme_O: 2, viseme_U: 3, viseme_FF: 4 }),
    ).toBe(false);
    const inherited = Object.create({ "mouth-open": 0, openclinxr_mouth_open: 1 }) as Record<
      string,
      number
    >;
    expect(hasAnnyMpfbFaceMorphs(inherited)).toBe(false);
    const inheritedToString = Object.create({ toString: 0, "eye-left-slit": 0 }) as Record<
      string,
      number
    >;
    expect(hasAnnyMpfbFaceMorphs(inheritedToString)).toBe(false);
    expect(hasAnnyMpfbFaceMorphs(Object.create(null) as Record<string, number>)).toBe(false);
  });
});

describe("applyGnmExpressionWeightsToAnnyFace on meshes", () => {
  it("on the body writes mapped targets (incl. zeros) while unmapped targets and viseme_aa keep sentinels", () => {
    const { dict, influences } = bodyMesh(0.123);
    const result = applyGnmExpressionWeightsToAnnyFace(dict, influences, {
      jaw_drop: 1,
      brow_lower: 0.5,
      lip_press: 0.25,
      lip_corner_pull: 0.8,
    });
    // 29 written: all 30 Anny targets except viseme_aa (mouth-open wins the jaw).
    expect(result.appliedCount).toBe(29);
    expect(result.nonZeroCount).toBe(5);
    expect(result.maxWeight).toBeCloseTo(0.56, 12);
    expect(at(dict, influences, "mouth-open")).toBe(0.3);
    expect(at(dict, influences, "viseme_aa")).toBe(0.123);
    expect(at(dict, influences, "eyebrows-left-down")).toBe(0.3);
    expect(at(dict, influences, "eyebrows-right-down")).toBe(0.3);
    expect(at(dict, influences, "mouth-compression")).toBe(0.25);
    expect(at(dict, influences, "mouth-corner-puller")).toBeCloseTo(0.56, 12);
    expect(at(dict, influences, "eye-left-slit")).toBe(0);
    expect(at(dict, influences, "eyebrows-left-inner-up")).toBe(0);
    expect(at(dict, influences, "neck-platysma")).toBe(0);
    for (const name of UNMAPPED_BODY_TARGETS) {
      expect(at(dict, influences, name), name).toBe(0.123);
    }
  });

  it("on a teeth-only mesh writes only viseme_aa, 0.195 at jaw_drop 1", () => {
    const names = ["viseme_aa", "viseme_E", "viseme_I", "viseme_O", "viseme_U", "viseme_FF", "viseme_PP"];
    const { dict, influences } = meshFor(names, 0.42);
    const result = applyGnmExpressionWeightsToAnnyFace(dict, influences, { jaw_drop: 1, brow_lower: 1 });
    expect(result.appliedCount).toBe(1);
    expect(result.nonZeroCount).toBe(1);
    expect(result.maxWeight).toBe(0.65 * 0.3);
    expect(at(dict, influences, "viseme_aa")).toBe(0.65 * 0.3);
    expect(at(dict, influences, "viseme_aa")).toBeCloseTo(0.195, 12);
    for (const name of names) {
      if (name !== "viseme_aa") {
        expect(at(dict, influences, name), name).toBe(0.42);
      }
    }
  });

  it("on a legacy-only mesh writes openclinxr_mouth_open", () => {
    const { dict, influences } = meshFor(["openclinxr_mouth_open", "viseme_E"], 0.42);
    const result = applyGnmExpressionWeightsToAnnyFace(dict, influences, { jaw_drop: 1 });
    expect(result).toEqual({ appliedCount: 1, nonZeroCount: 1, maxWeight: 0.3 });
    expect(at(dict, influences, "openclinxr_mouth_open")).toBe(0.3);
    expect(at(dict, influences, "viseme_E")).toBe(0.42);
  });

  it("with both mouth-open and openclinxr_mouth_open writes only mouth-open, and legacy beats viseme_aa", () => {
    const both = meshFor(["openclinxr_mouth_open", "mouth-open", "viseme_aa"], 0.42);
    const bothResult = applyGnmExpressionWeightsToAnnyFace(both.dict, both.influences, { jaw_drop: 1 });
    expect(bothResult).toEqual({ appliedCount: 1, nonZeroCount: 1, maxWeight: 0.3 });
    expect(at(both.dict, both.influences, "mouth-open")).toBe(0.3);
    expect(at(both.dict, both.influences, "openclinxr_mouth_open")).toBe(0.42);
    expect(at(both.dict, both.influences, "viseme_aa")).toBe(0.42);

    const legacyAndTeeth = meshFor(["viseme_aa", "openclinxr_mouth_open"], 0.42);
    const legacyResult = applyGnmExpressionWeightsToAnnyFace(legacyAndTeeth.dict, legacyAndTeeth.influences, {
      jaw_drop: 1,
    });
    expect(legacyResult).toEqual({ appliedCount: 1, nonZeroCount: 1, maxWeight: 0.3 });
    expect(at(legacyAndTeeth.dict, legacyAndTeeth.influences, "openclinxr_mouth_open")).toBe(0.3);
    expect(at(legacyAndTeeth.dict, legacyAndTeeth.influences, "viseme_aa")).toBe(0.42);
  });

  it("releases: drive all channels, then apply {} so every mapped influence is 0", () => {
    const { dict, influences } = bodyMesh(0);
    const driven = applyGnmExpressionWeightsToAnnyFace(dict, influences, {
      brow_inner_raise: 1,
      brow_outer_raise: 1,
      brow_lower: 1,
      upper_lid_raise: 1,
      lid_tighten: 1,
      eyes_close: 1,
      cheek_raise: 1,
      nose_wrinkle_upper_lip_raise: 1,
      lip_corner_pull: 1,
      lip_corner_depress: 1,
      lip_press: 1,
      lip_funnel_pucker: 1,
      jaw_drop: 1,
      lower_lip_depress: 1,
      lip_stretch: 1,
      chin_raise: 1,
    });
    expect(driven.appliedCount).toBe(29);
    expect(at(dict, influences, "mouth-open")).toBe(0.3);
    expect(at(dict, influences, "mouth-compression")).toBe(1);

    const released = applyGnmExpressionWeightsToAnnyFace(dict, influences, {});
    expect(released).toEqual({ appliedCount: 29, nonZeroCount: 0, maxWeight: 0 });
    for (const name of EXPECTED_ANNY_TARGETS) {
      expect(at(dict, influences, name), name).toBe(0);
    }
  });

  it("never drives mouth-depression-retraction.001 or nose-left-elevation, even with all 16 channels at 1 over 0.9 influences", () => {
    const allOnes: Record<string, number> = {
      brow_inner_raise: 1,
      brow_outer_raise: 1,
      brow_lower: 1,
      upper_lid_raise: 1,
      lid_tighten: 1,
      eyes_close: 1,
      cheek_raise: 1,
      nose_wrinkle_upper_lip_raise: 1,
      lip_corner_pull: 1,
      lip_corner_depress: 1,
      lip_press: 1,
      lip_funnel_pucker: 1,
      jaw_drop: 1,
      lower_lip_depress: 1,
      lip_stretch: 1,
      chin_raise: 1,
    };
    const resolved = resolveAnnyMpfbWeightsFromGnm(allOnes);
    expect(resolved["mouth-depression-retraction.001"]).toBe(0);
    expect(resolved["nose-left-elevation"]).toBe(0);

    const { dict, influences } = bodyMesh(0.9);
    applyGnmExpressionWeightsToAnnyFace(dict, influences, allOnes);
    expect(at(dict, influences, "mouth-depression-retraction.001")).toBe(0);
    expect(at(dict, influences, "nose-left-elevation")).toBe(0);
  });
});

describe("applyGnmExpressionWeightsToAnnyFace gates, blend, and bounds", () => {
  it("enabled:false and blend:0 leave influences identical and return all zeros", () => {
    const { dict, influences } = bodyMesh();
    const before = [...influences];
    expect(
      applyGnmExpressionWeightsToAnnyFace(dict, influences, { jaw_drop: 1 }, { enabled: false }),
    ).toEqual({ appliedCount: 0, nonZeroCount: 0, maxWeight: 0 });
    expect(influences).toEqual(before);
    expect(
      applyGnmExpressionWeightsToAnnyFace(dict, influences, { jaw_drop: 1 }, { blend: 0 }),
    ).toEqual({ appliedCount: 0, nonZeroCount: 0, maxWeight: 0 });
    expect(influences).toEqual(before);
    expect(
      applyGnmExpressionWeightsToAnnyFace(dict, influences, { jaw_drop: 1 }, { blend: -1 }),
    ).toEqual({ appliedCount: 0, nonZeroCount: 0, maxWeight: 0 });
    expect(influences).toEqual(before);
  });

  it("returns all zeros without throwing for missing dict or influences", () => {
    const influences = [0.11, 0.22];
    expect(applyGnmExpressionWeightsToAnnyFace(null, influences, { jaw_drop: 1 })).toEqual({
      appliedCount: 0,
      nonZeroCount: 0,
      maxWeight: 0,
    });
    expect(influences).toEqual([0.11, 0.22]);
    expect(applyGnmExpressionWeightsToAnnyFace({ "mouth-open": 0 }, null, { jaw_drop: 1 })).toEqual({
      appliedCount: 0,
      nonZeroCount: 0,
      maxWeight: 0,
    });
    expect(applyGnmExpressionWeightsToAnnyFace(undefined, undefined, { jaw_drop: 1 })).toEqual({
      appliedCount: 0,
      nonZeroCount: 0,
      maxWeight: 0,
    });
  });

  it("blend 0.5 arithmetic blends from the current influence toward the weight", () => {
    const names = ["mouth-open", "eyebrows-left-down", "mouth-compression", "eye-left-closure"];
    const { dict, influences } = meshFor(names, 0);
    influences[0] = 0.2;
    influences[1] = 0.4;
    influences[2] = 0.8;
    influences[3] = 0.9;
    const result = applyGnmExpressionWeightsToAnnyFace(
      dict,
      influences,
      { jaw_drop: 1, brow_lower: 0.8, lip_press: 0 },
      { blend: 0.5 },
    );
    expect(result.appliedCount).toBe(4);
    expect(result.nonZeroCount).toBe(4);
    expect(result.maxWeight).toBeCloseTo(0.45, 12);
    // mouth-open: 0.2*0.5 + 0.3*0.5; down: 0.4*0.5 + 0.48*0.5; compression: 0.8*0.5 + 0; closure: 0.9*0.5 + 0.
    expect(influences[0]).toBeCloseTo(0.25, 12);
    expect(influences[1]).toBeCloseTo(0.44, 12);
    expect(influences[2]).toBeCloseTo(0.4, 12);
    expect(influences[3]).toBeCloseTo(0.45, 12);
  });

  it("treats undefined or non-finite blend as 1 and clamps blend above 1 to 1", () => {
    for (const blend of [undefined, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 2]) {
      const { dict, influences } = meshFor(["eyebrows-left-down"], 0.9);
      const result = applyGnmExpressionWeightsToAnnyFace(dict, influences, { brow_lower: 0.4 }, { blend });
      expect(influences[0], String(blend)).toBe(0.24);
      expect(result).toEqual({ appliedCount: 1, nonZeroCount: 1, maxWeight: 0.24 });
    }
  });

  it("uses 0 as base for a NaN (or infinite) current influence", () => {
    const { dict, influences } = meshFor(["eyebrows-left-down", "mouth-compression"], 0);
    influences[0] = Number.NaN;
    influences[1] = Number.POSITIVE_INFINITY;
    const result = applyGnmExpressionWeightsToAnnyFace(
      dict,
      influences,
      { brow_lower: 0.8, lip_press: 0.4 },
      { blend: 0.5 },
    );
    expect(result.appliedCount).toBe(2);
    expect(result.nonZeroCount).toBe(2);
    expect(result.maxWeight).toBeCloseTo(0.24, 12);
    expect(Number.isFinite(influences[0])).toBe(true);
    expect(influences[0]).toBeCloseTo(0.24, 12);
    expect(influences[1]).toBeCloseTo(0.2, 12);
  });

  it("caps a pre-existing mouth-open 0.9 at blend 0.5 to <= cap, for mouth-open and the legacy jaw", () => {
    const mouth = meshFor(["mouth-open"], 0.9);
    const mouthResult = applyGnmExpressionWeightsToAnnyFace(mouth.dict, mouth.influences, { jaw_drop: 1 }, {
      blend: 0.5,
    });
    // 0.9*0.5 + 0.3*0.5 = 0.6, capped to 0.3.
    expect(mouth.influences[0]).toBe(0.3);
    expect(mouth.influences[0]).toBeLessThanOrEqual(MOUTH_OPEN_CAP);
    expect(mouthResult).toEqual({ appliedCount: 1, nonZeroCount: 1, maxWeight: 0.3 });

    const legacy = meshFor(["openclinxr_mouth_open"], 0.9);
    applyGnmExpressionWeightsToAnnyFace(legacy.dict, legacy.influences, { jaw_drop: 0 }, { blend: 0.5 });
    // 0.9*0.5 + 0 = 0.45, still capped to 0.3 even with a zero jaw weight.
    expect(legacy.influences[0]).toBe(0.3);
  });

  it("works on a Float32Array and keeps the stored jaw value <= MOUTH_OPEN_CAP", () => {
    const dict: Record<string, number> = { "mouth-open": 0, "eyebrows-left-down": 1, viseme_aa: 2 };
    const influences = new Float32Array([0, 0, 0.123]);
    const result = applyGnmExpressionWeightsToAnnyFace(
      dict,
      influences,
      { jaw_drop: 1, brow_lower: 0.5 },
    );
    expect(result.appliedCount).toBe(2);
    expect(result.nonZeroCount).toBe(2);
    expect(influences[0]).toBeLessThanOrEqual(MOUTH_OPEN_CAP);
    expect(influences[0]).toBeLessThanOrEqual(0.3);
    expect(influences[0]).toBeCloseTo(0.3, 6);
    expect(influences[1]).toBeCloseTo(0.3, 6);
    expect(influences[2]).toBe(Math.fround(0.123));
    // maxWeight spans every written target, so the 0.3 brow weight wins here;
    // the jaw influence itself is the stepped-down stored value just under the cap.
    expect(result.maxWeight).toBeCloseTo(0.3, 6);

    const blendedDict: Record<string, number> = { "mouth-open": 0 };
    const blended = new Float32Array([0.9]);
    const blendedResult = applyGnmExpressionWeightsToAnnyFace(
      blendedDict,
      blended,
      { jaw_drop: 1 },
      { blend: 0.5 },
    );
    expect(blended[0]).toBeLessThanOrEqual(MOUTH_OPEN_CAP);
    expect(blended[0]).toBeCloseTo(0.3, 6);
    expect(blendedResult.maxWeight).toBeLessThanOrEqual(MOUTH_OPEN_CAP);
  });

  it("caps a pre-existing teeth-only viseme_aa 0.9 at blend 0.5 to exactly the cap, at jaw_drop 1 and 0", () => {
    const names = ["viseme_aa", "viseme_E", "viseme_I", "viseme_O", "viseme_U", "viseme_FF", "viseme_PP"];
    for (const jaw_drop of [1, 0]) {
      const { dict, influences } = meshFor(names, 0.9);
      const result = applyGnmExpressionWeightsToAnnyFace(dict, influences, { jaw_drop }, { blend: 0.5 });
      expect(at(dict, influences, "viseme_aa"), `jaw_drop ${jaw_drop}`).toBe(MOUTH_OPEN_CAP);
      expect(result.maxWeight).toBeLessThanOrEqual(MOUTH_OPEN_CAP);
      expect(result.appliedCount).toBe(1);
    }

    const floatDict: Record<string, number> = { viseme_aa: 0, viseme_E: 1 };
    const floatInfluences = new Float32Array([0.9, 0.9]);
    const floatResult = applyGnmExpressionWeightsToAnnyFace(
      floatDict,
      floatInfluences,
      { jaw_drop: 1 },
      { blend: 0.5 },
    );
    expect(floatInfluences[0]).toBeLessThanOrEqual(MOUTH_OPEN_CAP);
    expect(floatInfluences[0]).toBeCloseTo(0.3, 6);
    expect(floatResult.maxWeight).toBeLessThanOrEqual(MOUTH_OPEN_CAP);
  });

  it("falls back from an invalid mouth-open index to a valid viseme_aa, and legacy beats viseme_aa when mouth-open is invalid", () => {
    for (const invalidIndex of [-1, 0.5, Number.NaN, 2]) {
      const dict: Record<string, number> = { "mouth-open": invalidIndex, viseme_aa: 1 };
      const influences = [0.42, 0.42];
      const result = applyGnmExpressionWeightsToAnnyFace(dict, influences, { jaw_drop: 1 });
      expect(result.appliedCount, String(invalidIndex)).toBe(1);
      expect(influences[1], String(invalidIndex)).toBe(0.65 * 0.3);
      expect(influences[0], String(invalidIndex)).toBe(0.42);
      expect(influences.length).toBe(2);
    }

    const dict: Record<string, number> = {
      "mouth-open": -1,
      openclinxr_mouth_open: 0,
      viseme_aa: 1,
    };
    const influences = [0.42, 0.42];
    const result = applyGnmExpressionWeightsToAnnyFace(dict, influences, { jaw_drop: 1 });
    expect(result.appliedCount).toBe(1);
    expect(influences[0]).toBe(MOUTH_OPEN_CAP);
    expect(influences[1]).toBe(0.42);
    expect(influences.length).toBe(2);
  });

  it("skips out-of-range, negative, fractional, NaN, and non-number indices without extending influences", () => {
    const influences = [0.123, 0.234, 0.345];
    const dict: Record<string, number> = {
      "eyebrows-left-down": 0,
      "eyebrows-right-down": 99,
      "eye-left-slit": -1,
      "eye-right-slit": 0.5,
      "eye-left-closure": Number.NaN,
      "eye-right-closure": 3,
      "mouth-compression": 2,
      "mouth-open": 1.5,
      "mouth-corner-puller": "1" as unknown as number,
    };
    const result = applyGnmExpressionWeightsToAnnyFace(dict, influences, {
      brow_lower: 1,
      lid_tighten: 1,
      eyes_close: 1,
      lip_press: 0.9,
      jaw_drop: 1,
      lip_corner_pull: 1,
    });
    expect(result).toEqual({ appliedCount: 2, nonZeroCount: 2, maxWeight: 0.9 });
    expect(influences).toEqual([0.6, 0.234, 0.9]);
    expect(influences.length).toBe(3);
  });

  it("writes a zero weight over a pre-existing influence and reports exact zero counts", () => {
    const { dict, influences } = meshFor(["eyebrows-left-down"], 0.9);
    const result = applyGnmExpressionWeightsToAnnyFace(dict, influences, {});
    expect(result).toEqual({ appliedCount: 1, nonZeroCount: 0, maxWeight: 0 });
    expect(influences[0]).toBe(0);
  });
});
