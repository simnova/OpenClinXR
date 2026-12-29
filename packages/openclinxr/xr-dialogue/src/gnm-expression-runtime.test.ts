import { describe, expect, it } from "vitest";
import { expressionWeightsForEmotion, type UiXrExpressionEmotion } from "@xr-dialogue-lib/actor-turn-playback";
import {
  applyGnmExpressionWeightsToMorphDict,
  GNM_EXPRESSION_CHANNELS,
  isGnmExpressionModeEnabled,
  resolveGnmRuntimeExpressionWeights,
} from "@xr-dialogue-lib/gnm-runtime";
import { MOUTH_OPEN_CAP } from "@xr-dialogue-lib/viseme-core";
import { createGnmExpressionBridge } from "@openclinxr/xr-dialogue/package-viseme";

const EMOTIONS: UiXrExpressionEmotion[] = ["neutral", "anxious", "concerned", "reassured", "pain"];
const TONGUE_RE = /tongue/u;

function expectAllClamped(weights: Record<string, number>): void {
  for (const [key, value] of Object.entries(weights)) {
    expect(Number.isFinite(value), key).toBe(true);
    expect(value, key).toBeGreaterThanOrEqual(0);
    expect(value, key).toBeLessThanOrEqual(1);
  }
}

describe("GNM expression mode gate is strictly opt-in", () => {
  it("defaults to false with no options, empty options, explicit false, and non-'1' env values", () => {
    expect(isGnmExpressionModeEnabled()).toBe(false);
    expect(isGnmExpressionModeEnabled({})).toBe(false);
    expect(isGnmExpressionModeEnabled({ gnmExpressionMode: false })).toBe(false);
    expect(isGnmExpressionModeEnabled({ env: {} })).toBe(false);
    expect(isGnmExpressionModeEnabled({ env: { OPENCLINXR_GNM_EXPRESSIONS: "0" } })).toBe(false);
    expect(isGnmExpressionModeEnabled({ env: { OPENCLINXR_GNM_EXPRESSIONS: "true" } })).toBe(false);
    expect(isGnmExpressionModeEnabled({ env: { OPENCLINXR_GNM_EXPRESSIONS: "" } })).toBe(false);
    expect(isGnmExpressionModeEnabled({ env: { OPENCLINXR_GNM_EXPRESSIONS: undefined } })).toBe(false);
    expect(isGnmExpressionModeEnabled({ gnmExpressionMode: false, env: { OPENCLINXR_GNM_EXPRESSIONS: "0" } })).toBe(false);
  });

  it("enables on flag === true or env === '1' (either signal wins)", () => {
    expect(isGnmExpressionModeEnabled({ gnmExpressionMode: true })).toBe(true);
    expect(isGnmExpressionModeEnabled({ env: { OPENCLINXR_GNM_EXPRESSIONS: "1" } })).toBe(true);
    expect(isGnmExpressionModeEnabled({ gnmExpressionMode: true, env: { OPENCLINXR_GNM_EXPRESSIONS: "0" } })).toBe(true);
    expect(isGnmExpressionModeEnabled({ gnmExpressionMode: false, env: { OPENCLINXR_GNM_EXPRESSIONS: "1" } })).toBe(true);
  });
});

describe("package-viseme export", () => {
  it("publishes the GNM bridge factory from package-viseme", async () => {
    expect(typeof createGnmExpressionBridge).toBe("function");
    const bridge = createGnmExpressionBridge();
    expect(bridge.update({ slots: [], nowMs: 0, deltaSeconds: 1 / 60 })).toEqual({
      enabled: false,
      appliedMeshes: 0,
      appliedTargets: 0,
      headLoaded: false,
      cue: null,
    });
  });
});

describe("compact GNM channel list", () => {
  it("is the exact shared 16-target canonical contract (matching GNM_COMPACT_WEBXR_MORPH_TARGETS)", () => {
    expect(GNM_EXPRESSION_CHANNELS).toEqual([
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
    ]);
    expect(GNM_EXPRESSION_CHANNELS.length).toBe(16);
    expect(new Set(GNM_EXPRESSION_CHANNELS).size).toBe(GNM_EXPRESSION_CHANNELS.length);
    const joined = GNM_EXPRESSION_CHANNELS.join(" ");
    expect(joined).toMatch(/brow_/u);
    expect(joined).toMatch(/lid/u);
    expect(joined).toMatch(/cheek_/u);
    expect(joined).toMatch(/jaw_drop/u);
    expect(joined).toMatch(/lip_/u);
  });

  it("explicitly excludes every tongue-protrusion channel", () => {
    for (const channel of GNM_EXPRESSION_CHANNELS) {
      expect(channel).not.toMatch(TONGUE_RE);
    }
    expect(GNM_EXPRESSION_CHANNELS).not.toContain("tongueOut");
    expect(GNM_EXPRESSION_CHANNELS).not.toContain("tongue_out");
  });
});

describe("resolveGnmRuntimeExpressionWeights", () => {
  it("produces only compact GNM channels, clamped, for every emotion at rest", () => {
    for (const emotion of EMOTIONS) {
      const weights = resolveGnmRuntimeExpressionWeights(emotion, expressionWeightsForEmotion(emotion));
      expect(Object.keys(weights).sort()).toEqual([...GNM_EXPRESSION_CHANNELS].sort());
      expectAllClamped(weights);
    }
  });

  it("orders brow/cheek tension pain > anxious/concerned > neutral, and smile peaks at reassured", () => {
    const byEmotion = Object.fromEntries(
      EMOTIONS.map((emotion) => [
        emotion,
        resolveGnmRuntimeExpressionWeights(emotion, expressionWeightsForEmotion(emotion)),
      ]),
    ) as Record<UiXrExpressionEmotion, Record<string, number>>;
    expect(byEmotion.pain["brow_lower"]).toBeGreaterThan(byEmotion.anxious["brow_lower"]!);
    expect(byEmotion.anxious["brow_lower"]).toBeGreaterThan(byEmotion.reassured["brow_lower"]!);
    expect(byEmotion.reassured["brow_lower"]).toBeGreaterThan(byEmotion.neutral["brow_lower"]!);
    expect(byEmotion.pain["cheek_raise"]).toBeGreaterThan(byEmotion.neutral["cheek_raise"]!);
    expect(byEmotion.pain["lid_tighten"]).toBeGreaterThan(byEmotion.neutral["lid_tighten"]!);
    expect(byEmotion.reassured["lip_corner_pull"]).toBeGreaterThan(byEmotion.pain["lip_corner_pull"]!);
    expect(byEmotion.reassured["lip_corner_pull"]).toBeGreaterThan(byEmotion.neutral["lip_corner_pull"]!);
  });

  it("drives the previously unaddressed upper-face targets from emotion/base weights", () => {
    const byEmotion = Object.fromEntries(
      EMOTIONS.map((emotion) => [
        emotion,
        resolveGnmRuntimeExpressionWeights(emotion, expressionWeightsForEmotion(emotion)),
      ]),
    ) as Record<UiXrExpressionEmotion, Record<string, number>>;
    // Pain grimace: AU9/10 nose wrinkle peaks at pain, above anxious worry.
    expect(byEmotion.pain["nose_wrinkle_upper_lip_raise"]).toBeGreaterThan(byEmotion.anxious["nose_wrinkle_upper_lip_raise"]!);
    expect(byEmotion.anxious["nose_wrinkle_upper_lip_raise"]).toBeGreaterThan(byEmotion.neutral["nose_wrinkle_upper_lip_raise"]!);
    expect(byEmotion.pain["eyes_close"]).toBeGreaterThan(byEmotion.anxious["eyes_close"]!);
    expect(byEmotion.anxious["eyes_close"]).toBeGreaterThan(byEmotion.neutral["eyes_close"]!);
    expect(byEmotion.pain["chin_raise"]).toBeGreaterThan(byEmotion.neutral["chin_raise"]!);
    expect(byEmotion.pain["brow_outer_raise"]).toBeGreaterThan(byEmotion.neutral["brow_outer_raise"]!);
    // Upper-lid raise is antagonistic to lid tightening: concerned > pain.
    expect(byEmotion.concerned["upper_lid_raise"]).toBeGreaterThan(byEmotion.pain["upper_lid_raise"]!);
    // Lip stretch follows the reassured smile; lower-lip depression follows jaw opening.
    expect(byEmotion.reassured["lip_stretch"]).toBeGreaterThan(byEmotion.neutral["lip_stretch"]!);
    expect(byEmotion.pain["lower_lip_depress"]).toBeGreaterThan(byEmotion.neutral["lower_lip_depress"]!);
  });

  it("lets the emotion label lift zero base weights (pain with zero base > neutral with zero base)", () => {
    const zero = { mouthOpen: 0, browConcern: 0, cheekTension: 0 };
    const pain = resolveGnmRuntimeExpressionWeights("pain", zero);
    const neutral = resolveGnmRuntimeExpressionWeights("neutral", zero);
    expect(pain["brow_lower"]).toBeGreaterThan(neutral["brow_lower"]!);
    expect(pain["jaw_drop"]).toBeGreaterThan(neutral["jaw_drop"]!);
  });

  it("clamps rest/neutral jaw_drop to <= 0.05 even with extreme base weights or a rest viseme", () => {
    const preset = resolveGnmRuntimeExpressionWeights("neutral", expressionWeightsForEmotion("neutral"));
    expect(preset["jaw_drop"]).toBeLessThanOrEqual(0.05);

    const extreme = resolveGnmRuntimeExpressionWeights("neutral", {
      mouthOpen: 1,
      browConcern: 1,
      cheekTension: 1,
    });
    expect(extreme["jaw_drop"]).toBe(0.05);

    const restViseme = resolveGnmRuntimeExpressionWeights(
      "neutral",
      { mouthOpen: 1, browConcern: 1, cheekTension: 1 },
      { shape: "sil", weight: 1 },
    );
    expect(restViseme["jaw_drop"]).toBeLessThanOrEqual(0.05);
  });

  it("lets an active open viseme override the neutral rest jaw cap (speech is not rest)", () => {
    const speaking = resolveGnmRuntimeExpressionWeights(
      "neutral",
      expressionWeightsForEmotion("neutral"),
      { shape: "AA", weight: 1 },
    );
    expect(speaking["jaw_drop"]).toBeGreaterThan(0.05);
  });

  it("clamps closed bilabial jaw_drop to <= 0.04 for every bilabial spelling, sealing the mouth", () => {
    expect(resolveGnmRuntimeExpressionWeights("pain", { mouthOpen: 1, browConcern: 1, cheekTension: 1 }, { shape: "PP", weight: 1 })["jaw_drop"]).toBe(0.02);
    const shapes = ["PP", "pp", "viseme_PP", "P", "B", "M", "bilabial", "bilabial_close", "closed"];
    for (const shape of shapes) {
      const weights = resolveGnmRuntimeExpressionWeights(
        "pain",
        { mouthOpen: 1, browConcern: 1, cheekTension: 1 },
        { shape, weight: 1 },
      );
      expect(weights["jaw_drop"], shape).toBeLessThanOrEqual(0.04);
      expect(weights["lip_press"], shape).toBeGreaterThan(0.8);
      expectAllClamped(weights);
    }
    // Weight omitted still counts as the active bilabial shape.
    const noWeight = resolveGnmRuntimeExpressionWeights("pain", expressionWeightsForEmotion("pain"), { shape: "PP" });
    expect(noWeight["jaw_drop"]).toBeLessThanOrEqual(0.04);
  });

  it("never emits tongue channels for any emotion or viseme, including dental TH", () => {
    for (const emotion of EMOTIONS) {
      for (const shape of ["AA", "TH", "FF", "OU", "E", "PP", "rest"]) {
        const weights = resolveGnmRuntimeExpressionWeights(emotion, expressionWeightsForEmotion(emotion), {
          shape,
          weight: 1,
        });
        for (const key of Object.keys(weights)) {
          expect(key).not.toMatch(TONGUE_RE);
        }
        expectAllClamped(weights);
      }
    }
    const dental = resolveGnmRuntimeExpressionWeights("neutral", expressionWeightsForEmotion("neutral"), {
      shape: "TH",
      weight: 1,
    });
    expect(dental["jaw_drop"]).toBeLessThanOrEqual(0.2);
  });

  it("shapes jaw/funnel/pucker/smile by viseme category", () => {
    const base = expressionWeightsForEmotion("neutral");
    const aa = resolveGnmRuntimeExpressionWeights("neutral", base, { shape: "AA", weight: 1 });
    const ou = resolveGnmRuntimeExpressionWeights("neutral", base, { shape: "OU", weight: 1 });
    const wide = resolveGnmRuntimeExpressionWeights("neutral", base, { shape: "E", weight: 1 });
    const teeth = resolveGnmRuntimeExpressionWeights("neutral", base, { shape: "FF", weight: 1 });
    expect(aa["jaw_drop"]).toBeGreaterThan(ou["jaw_drop"]!);
    expect(aa["jaw_drop"]).toBeGreaterThan(teeth["jaw_drop"]!);
    expect(ou["lip_funnel_pucker"]).toBeGreaterThan(aa["lip_funnel_pucker"]!);
    expect(wide["lip_corner_pull"]).toBeGreaterThan(aa["lip_corner_pull"]!);
    expect(teeth["jaw_drop"]).toBeLessThanOrEqual(0.2);
    // Mouth-adjacent canonical targets follow the viseme too.
    expect(wide["lip_stretch"]).toBeGreaterThan(aa["lip_stretch"]!);
    expect(teeth["lip_stretch"]).toBeGreaterThan(aa["lip_stretch"]!);
    expect(aa["lower_lip_depress"]).toBeGreaterThan(teeth["lower_lip_depress"]!);
    expect(ou["lower_lip_depress"]).toBeLessThan(aa["lower_lip_depress"]!);
  });

  it("caps jaw_drop at MOUTH_OPEN_CAP for every emotion/viseme/base combination", () => {
    expect(MOUTH_OPEN_CAP).toBe(0.3);
    const shapes = ["AA", "OU", "E", "FF", "TH", "PP", "L", "sil", "rest"];
    for (const emotion of EMOTIONS) {
      for (const baseWeights of [
        expressionWeightsForEmotion(emotion),
        { mouthOpen: 1, browConcern: 1, cheekTension: 1 },
        { mouthOpen: 0, browConcern: 0, cheekTension: 0 },
      ]) {
        for (const shape of shapes) {
          const weights = resolveGnmRuntimeExpressionWeights(emotion, baseWeights, { shape, weight: 1 });
          expect(weights["jaw_drop"], `${emotion}/${shape}`).toBeLessThanOrEqual(MOUTH_OPEN_CAP);
          expectAllClamped(weights);
        }
        const noViseme = resolveGnmRuntimeExpressionWeights(emotion, baseWeights);
        expect(noViseme["jaw_drop"], `${emotion}/no-viseme`).toBeLessThanOrEqual(MOUTH_OPEN_CAP);
      }
    }
    const open = resolveGnmRuntimeExpressionWeights("pain", { mouthOpen: 1, browConcern: 1, cheekTension: 1 }, { shape: "AA", weight: 1 });
    expect(open["jaw_drop"]).toBeLessThanOrEqual(MOUTH_OPEN_CAP);
  });

  it("orders viseme jaw targets teeth < rounded < wide < mid < open scaled so open is the cap", () => {
    const base = expressionWeightsForEmotion("neutral");
    const jawFor = (shape: string) =>
      resolveGnmRuntimeExpressionWeights("neutral", base, { shape, weight: 1 })["jaw_drop"]!;
    const teeth = jawFor("FF");
    const rounded = jawFor("OU");
    const wide = jawFor("E");
    const mid = jawFor("L");
    const open = jawFor("AA");
    expect(teeth).toBeCloseTo(0.08);
    expect(rounded).toBeCloseTo(0.13);
    expect(wide).toBeCloseTo(0.18);
    expect(mid).toBeCloseTo(0.2);
    expect(open).toBeCloseTo(MOUTH_OPEN_CAP);
    expect(teeth).toBeLessThan(rounded);
    expect(rounded).toBeLessThan(wide);
    expect(wide).toBeLessThan(mid);
    expect(mid).toBeLessThan(open);
    expect(jawFor("TH")).toBeLessThanOrEqual(0.1);
  });

  it("caps jaw_drop at 0.05 for an explicit rest viseme in every emotion, but keeps the emotion jaw when no/empty viseme is given", () => {
    for (const emotion of EMOTIONS) {
      for (const shape of ["sil", "rest"]) {
        const weights = resolveGnmRuntimeExpressionWeights(emotion, expressionWeightsForEmotion(emotion), { shape, weight: 1 });
        expect(weights["jaw_drop"], `${emotion}/${shape}`).toBeLessThanOrEqual(0.05);
        const extreme = resolveGnmRuntimeExpressionWeights(emotion, { mouthOpen: 1, browConcern: 1, cheekTension: 1 }, { shape, weight: 1 });
        expect(extreme["jaw_drop"], `${emotion}/${shape}/extreme`).toBeLessThanOrEqual(0.05);
      }
    }
    const painBase = expressionWeightsForEmotion("pain");
    expect(resolveGnmRuntimeExpressionWeights("pain", painBase)["jaw_drop"]).toBeGreaterThan(0.05);
    // { weight: 1 } has an undefined shape; "" is the explicit empty shape.
    expect(resolveGnmRuntimeExpressionWeights("pain", painBase, { weight: 1 })["jaw_drop"]).toBeGreaterThan(0.05);
    expect(resolveGnmRuntimeExpressionWeights("pain", painBase, { shape: "", weight: 1 })["jaw_drop"]).toBeGreaterThan(0.05);
    expect(resolveGnmRuntimeExpressionWeights("neutral", expressionWeightsForEmotion("neutral"))["jaw_drop"]).toBeLessThanOrEqual(0.05);
  });

  it("gives lip_press 0 for neutral at rest (lips already in contact) while bilabial still seals", () => {
    const neutralPreset = expressionWeightsForEmotion("neutral");
    expect(resolveGnmRuntimeExpressionWeights("neutral", neutralPreset)["lip_press"]).toBe(0);
    expect(resolveGnmRuntimeExpressionWeights("neutral", neutralPreset, { shape: "sil", weight: 1 })["lip_press"]).toBe(0);
    expect(resolveGnmRuntimeExpressionWeights("neutral", neutralPreset, { shape: "rest", weight: 1 })["lip_press"]).toBe(0);
    expect(
      resolveGnmRuntimeExpressionWeights("neutral", { mouthOpen: 0, browConcern: 0, cheekTension: 0 })["lip_press"],
    ).toBe(0);
    const bilabial = resolveGnmRuntimeExpressionWeights("neutral", neutralPreset, { shape: "PP", weight: 1 });
    expect(bilabial["lip_press"]).toBeGreaterThan(0.8);
  });

  it("sanitizes out-of-range and non-finite base/viseme values into clamped finite weights", () => {
    const weights = resolveGnmRuntimeExpressionWeights(
      "anxious",
      { mouthOpen: 7, browConcern: -3, cheekTension: Number.NaN },
      { shape: "AA", weight: 9 },
    );
    expectAllClamped(weights);
    const nanViseme = resolveGnmRuntimeExpressionWeights(
      "anxious",
      expressionWeightsForEmotion("anxious"),
      { shape: "AA", weight: Number.NaN },
    );
    expectAllClamped(nanViseme);
    const negativeViseme = resolveGnmRuntimeExpressionWeights(
      "anxious",
      expressionWeightsForEmotion("anxious"),
      { shape: "AA", weight: -2 },
    );
    expectAllClamped(negativeViseme);
  });
});

describe("applyGnmExpressionWeightsToMorphDict", () => {
  function dictAndInfluences() {
    return {
      morphTargetDictionary: { basis_neutral: 0, jaw_drop: 1, brow_lower: 2, chin_raise: 3, tongueOut: 4 },
      morphTargetInfluences: [0.11, 0.22, 0.33, 0.44, 0.55],
    };
  }

  it("does not mutate influences at all when the opt-in is off (default)", () => {
    const { morphTargetDictionary, morphTargetInfluences } = dictAndInfluences();
    const before = [...morphTargetInfluences];
    const weights = { jaw_drop: 0.9, brow_lower: 0.8 };
    for (const options of [undefined, {}, { gnmExpressionMode: false }, { env: { OPENCLINXR_GNM_EXPRESSIONS: "0" } }] as const) {
      const result = applyGnmExpressionWeightsToMorphDict(morphTargetDictionary, morphTargetInfluences, weights, options);
      expect(result).toEqual({ appliedCount: 0, skippedKeys: ["jaw_drop", "brow_lower"], mode: "disabled" });
      expect(morphTargetInfluences).toEqual(before);
    }
  });

  it("writes only present GNM channels by name when enabled (index 0 not privileged)", () => {
    const { morphTargetDictionary, morphTargetInfluences } = dictAndInfluences();
    const result = applyGnmExpressionWeightsToMorphDict(
      morphTargetDictionary,
      morphTargetInfluences,
      { jaw_drop: 0.5, brow_lower: 0.7, lip_corner_pull: 0.9, tongueOut: 1, notAGnmChannel: 1 },
      { gnmExpressionMode: true },
    );
    expect(result.mode).toBe("gnm");
    expect(result.appliedCount).toBe(2);
    expect(result.skippedKeys).toEqual(["lip_corner_pull", "tongueOut", "notAGnmChannel"]);
    expect(morphTargetInfluences).toEqual([0.11, MOUTH_OPEN_CAP, 0.7, 0.44, 0.55]);
  });

  it("enables via env injection and clamps written weights to [0, 1]", () => {
    const { morphTargetDictionary, morphTargetInfluences } = dictAndInfluences();
    const result = applyGnmExpressionWeightsToMorphDict(
      morphTargetDictionary,
      morphTargetInfluences,
      { jaw_drop: 2, chin_raise: -1 },
      { env: { OPENCLINXR_GNM_EXPRESSIONS: "1" } },
    );
    expect(result).toEqual({ appliedCount: 2, skippedKeys: [], mode: "gnm" });
    expect(morphTargetInfluences[1]).toBe(MOUTH_OPEN_CAP);
    expect(morphTargetInfluences[3]).toBe(0);
  });

  it("blends toward existing influences when blend is given", () => {
    const { morphTargetDictionary, morphTargetInfluences } = dictAndInfluences();
    morphTargetInfluences[1] = 0.2;
    const result = applyGnmExpressionWeightsToMorphDict(
      morphTargetDictionary,
      morphTargetInfluences,
      { jaw_drop: 0.8 },
      { gnmExpressionMode: true, blend: 0.5 },
    );
    expect(result.appliedCount).toBe(1);
    // Raw jaw_drop 0.8 is capped to MOUTH_OPEN_CAP before blending: 0.2*0.5 + 0.3*0.5.
    expect(morphTargetInfluences[1]).toBeCloseTo(0.25);
  });

  it("is out-of-bounds / malformed dictionary safe: skips without throwing or extending influences", () => {
    const influences = [0.1, 0.2];
    const dict = { jaw_drop: 5, brow_lower: -1, cheek_raise: 1, lid_tighten: 0 };
    const result = applyGnmExpressionWeightsToMorphDict(
      dict,
      influences,
      {
        jaw_drop: 0.9,
        brow_lower: 0.9,
        cheek_raise: Number.NaN,
        lid_tighten: 0.4,
      },
      { gnmExpressionMode: true },
    );
    expect(result.appliedCount).toBe(1);
    expect(result.skippedKeys).toEqual(["jaw_drop", "brow_lower", "cheek_raise"]);
    expect(influences.length).toBe(2);
    expect(influences).toEqual([0.4, 0.2]);
  });

  it("writes the canonical snake_case targets by name when present in the dictionary", () => {
    const weights = resolveGnmRuntimeExpressionWeights(
      "anxious",
      expressionWeightsForEmotion("anxious"),
      { shape: "PP", weight: 1 },
    );
    const morphTargetDictionary: Record<string, number> = {
      basis_neutral: 0,
      brow_inner_raise: 1,
      brow_outer_raise: 2,
      brow_lower: 3,
      upper_lid_raise: 4,
      lid_tighten: 5,
      eyes_close: 6,
      cheek_raise: 7,
      nose_wrinkle_upper_lip_raise: 8,
      lip_corner_pull: 9,
      lip_corner_depress: 10,
      lip_press: 11,
      lip_funnel_pucker: 12,
      jaw_drop: 13,
      lower_lip_depress: 14,
      lip_stretch: 15,
      chin_raise: 16,
      tongueOut: 17,
    };
    const morphTargetInfluences = new Array<number>(18).fill(0);
    const result = applyGnmExpressionWeightsToMorphDict(morphTargetDictionary, morphTargetInfluences, weights, {
      gnmExpressionMode: true,
    });
    expect(result).toEqual({ appliedCount: GNM_EXPRESSION_CHANNELS.length, skippedKeys: [], mode: "gnm" });
    const at = (name: string) => morphTargetInfluences[morphTargetDictionary[name]!]!;
    for (const channel of GNM_EXPRESSION_CHANNELS) {
      expect(at(channel), channel).toBeCloseTo(weights[channel]!);
    }
    expect(at("jaw_drop")).toBeLessThanOrEqual(0.04);
    expect(at("lip_press")).toBeGreaterThan(0.8);
    expect(at("basis_neutral")).toBe(0);
    expect(at("tongueOut")).toBe(0);
  });

  it("falls back to OpenXR camelCase L/R dictionary keys when canonical keys are absent (backwards-compatible)", () => {
    const morphTargetDictionary: Record<string, number> = {
      browInnerUpL: 0,
      browInnerUpR: 1,
      browOuterUpL: 2,
      browOuterUpR: 3,
      browLowererL: 4,
      browLowererR: 5,
      upperLidRaiserL: 6,
      upperLidRaiserR: 7,
      eyeSquintL: 8,
      eyeSquintR: 9,
      eyesClosedL: 10,
      eyesClosedR: 11,
      cheekSquintL: 12,
      cheekSquintR: 13,
      noseWrinklerL: 14,
      noseWrinklerR: 15,
      mouthSmileL: 16,
      mouthSmileR: 17,
      mouthFrownL: 18,
      mouthFrownR: 19,
      mouthClose: 20,
      mouthFunnel: 21,
      mouthPucker: 22,
      jawOpen: 23,
      lowerLipDepressorL: 24,
      lowerLipDepressorR: 25,
      lipStretcherL: 26,
      lipStretcherR: 27,
      chinRaiserB: 28,
      chinRaiserT: 29,
    };
    const morphTargetInfluences = new Array<number>(30).fill(0);
    const weights: Record<string, number> = {
      brow_inner_raise: 0.11,
      brow_outer_raise: 0.12,
      brow_lower: 0.13,
      upper_lid_raise: 0.14,
      lid_tighten: 0.15,
      eyes_close: 0.16,
      cheek_raise: 0.17,
      nose_wrinkle_upper_lip_raise: 0.18,
      lip_corner_pull: 0.19,
      lip_corner_depress: 0.2,
      lip_press: 0.21,
      lip_funnel_pucker: 0.22,
      jaw_drop: 0.9,
      lower_lip_depress: 0.23,
      lip_stretch: 0.24,
      chin_raise: 0.25,
    };
    const result = applyGnmExpressionWeightsToMorphDict(morphTargetDictionary, morphTargetInfluences, weights, {
      gnmExpressionMode: true,
    });
    expect(result).toEqual({ appliedCount: 16, skippedKeys: [], mode: "gnm" });
    const at = (name: string) => morphTargetInfluences[morphTargetDictionary[name]!]!;
    // Each symmetric canonical target drives both L/R camelCase indices equally.
    expect(at("browInnerUpL")).toBeCloseTo(0.11);
    expect(at("browInnerUpR")).toBeCloseTo(0.11);
    expect(at("browOuterUpL")).toBeCloseTo(0.12);
    expect(at("browOuterUpR")).toBeCloseTo(0.12);
    expect(at("browLowererL")).toBeCloseTo(0.13);
    expect(at("upperLidRaiserR")).toBeCloseTo(0.14);
    expect(at("eyeSquintL")).toBeCloseTo(0.15);
    expect(at("eyesClosedR")).toBeCloseTo(0.16);
    expect(at("cheekSquintR")).toBeCloseTo(0.17);
    expect(at("noseWrinklerL")).toBeCloseTo(0.18);
    expect(at("mouthSmileR")).toBeCloseTo(0.19);
    expect(at("mouthFrownL")).toBeCloseTo(0.2);
    expect(at("mouthClose")).toBeCloseTo(0.21);
    expect(at("mouthFunnel")).toBeCloseTo(0.22);
    expect(at("mouthPucker")).toBeCloseTo(0.22);
    // Raw jaw_drop is capped before landing on the legacy jawOpen index.
    expect(at("jawOpen")).toBe(MOUTH_OPEN_CAP);
    expect(at("lowerLipDepressorL")).toBeCloseTo(0.23);
    expect(at("lipStretcherR")).toBeCloseTo(0.24);
    expect(at("chinRaiserB")).toBeCloseTo(0.25);
    expect(at("chinRaiserT")).toBeCloseTo(0.25);
  });

  it("writes to _l/_r snake_case aliases when the canonical key is absent", () => {
    const morphTargetDictionary: Record<string, number> = {
      inner_brow_raiser_l: 0,
      inner_brow_raiser_r: 1,
      outer_brow_raiser_l: 2,
      outer_brow_raiser_r: 3,
      brow_lowerer_l: 4,
      brow_lowerer_r: 5,
      upper_lid_raiser_l: 6,
      upper_lid_raiser_r: 7,
      lid_tightener_l: 8,
      lid_tightener_r: 9,
      eyes_closed_l: 10,
      eyes_closed_r: 11,
      cheek_raiser_l: 12,
      cheek_raiser_r: 13,
      nose_wrinkler_l: 14,
      nose_wrinkler_r: 15,
      upper_lip_raiser_l: 16,
      upper_lip_raiser_r: 17,
      lip_corner_puller_l: 18,
      lip_corner_puller_r: 19,
      lip_corner_depressor_l: 20,
      lip_corner_depressor_r: 21,
      lip_pressor_l: 22,
      lip_pressor_r: 23,
      lip_funneler_lb: 24,
      lip_funneler_lt: 25,
      lip_funneler_rb: 26,
      lip_funneler_rt: 27,
      lip_pucker_l: 28,
      lip_pucker_r: 29,
      jawOpen: 30,
      lower_lip_depressor_l: 31,
      lower_lip_depressor_r: 32,
      lip_stretcher_l: 33,
      lip_stretcher_r: 34,
      chin_raiser_b: 35,
      chin_raiser_t: 36,
    };
    const morphTargetInfluences = new Array<number>(37).fill(0);
    const result = applyGnmExpressionWeightsToMorphDict(
      morphTargetDictionary,
      morphTargetInfluences,
      {
        brow_inner_raise: 0.11,
        brow_outer_raise: 0.12,
        brow_lower: 0.13,
        upper_lid_raise: 0.14,
        lid_tighten: 0.15,
        eyes_close: 0.16,
        cheek_raise: 0.17,
        nose_wrinkle_upper_lip_raise: 0.18,
        lip_corner_pull: 0.19,
        lip_corner_depress: 0.2,
        lip_press: 0.21,
        lip_funnel_pucker: 0.22,
        jaw_drop: 0.15,
        lower_lip_depress: 0.23,
        lip_stretch: 0.24,
        chin_raise: 0.25,
      },
      { gnmExpressionMode: true },
    );
    expect(result).toEqual({ appliedCount: 16, skippedKeys: [], mode: "gnm" });
    const at = (name: string) => morphTargetInfluences[morphTargetDictionary[name]!]!;
    expect(at("inner_brow_raiser_l")).toBeCloseTo(0.11);
    expect(at("inner_brow_raiser_r")).toBeCloseTo(0.11);
    expect(at("outer_brow_raiser_l")).toBeCloseTo(0.12);
    expect(at("outer_brow_raiser_r")).toBeCloseTo(0.12);
    expect(at("brow_lowerer_l")).toBeCloseTo(0.13);
    expect(at("brow_lowerer_r")).toBeCloseTo(0.13);
    expect(at("upper_lid_raiser_l")).toBeCloseTo(0.14);
    expect(at("upper_lid_raiser_r")).toBeCloseTo(0.14);
    expect(at("lid_tightener_l")).toBeCloseTo(0.15);
    expect(at("lid_tightener_r")).toBeCloseTo(0.15);
    expect(at("eyes_closed_l")).toBeCloseTo(0.16);
    expect(at("eyes_closed_r")).toBeCloseTo(0.16);
    expect(at("cheek_raiser_l")).toBeCloseTo(0.17);
    expect(at("cheek_raiser_r")).toBeCloseTo(0.17);
    expect(at("nose_wrinkler_l")).toBeCloseTo(0.18);
    expect(at("upper_lip_raiser_r")).toBeCloseTo(0.18);
    expect(at("lip_corner_puller_l")).toBeCloseTo(0.19);
    expect(at("lip_corner_puller_r")).toBeCloseTo(0.19);
    expect(at("lip_corner_depressor_l")).toBeCloseTo(0.2);
    expect(at("lip_corner_depressor_r")).toBeCloseTo(0.2);
    expect(at("lip_pressor_l")).toBeCloseTo(0.21);
    expect(at("lip_pressor_r")).toBeCloseTo(0.21);
    expect(at("lip_funneler_lb")).toBeCloseTo(0.22);
    expect(at("lip_funneler_rt")).toBeCloseTo(0.22);
    expect(at("lip_pucker_l")).toBeCloseTo(0.22);
    expect(at("lip_pucker_r")).toBeCloseTo(0.22);
    expect(at("jawOpen")).toBeCloseTo(0.15);
    expect(at("lower_lip_depressor_l")).toBeCloseTo(0.23);
    expect(at("lower_lip_depressor_r")).toBeCloseTo(0.23);
    expect(at("lip_stretcher_l")).toBeCloseTo(0.24);
    expect(at("lip_stretcher_r")).toBeCloseTo(0.24);
    expect(at("chin_raiser_b")).toBeCloseTo(0.25);
    expect(at("chin_raiser_t")).toBeCloseTo(0.25);
  });

  it("blends a canonical target landing on both L/R alias indices exactly once per index at blend 0.5", () => {
    const morphTargetInfluences = [0.2, 0.4];
    const result = applyGnmExpressionWeightsToMorphDict(
      { browLowererL: 0, browLowererR: 1 },
      morphTargetInfluences,
      { brow_lower: 0.8 },
      { gnmExpressionMode: true, blend: 0.5 },
    );
    expect(result).toEqual({ appliedCount: 1, skippedKeys: [], mode: "gnm" });
    // Each index blends once from its original influence: 0.2*0.5 + 0.8*0.5 = 0.5; 0.4*0.5 + 0.8*0.5 = 0.6.
    expect(morphTargetInfluences[0]).toBeCloseTo(0.5);
    expect(morphTargetInfluences[1]).toBeCloseTo(0.6);
  });

  it("writes the merged lip_funnel_pucker weight to funneler and pucker alias indices", () => {
    const dict = { lip_funneler_lb: 0, lip_pucker_l: 1 };
    const influences = [0, 0];
    const result = applyGnmExpressionWeightsToMorphDict(
      dict,
      influences,
      { lip_funnel_pucker: 0.7 },
      { gnmExpressionMode: true },
    );
    expect(result).toEqual({ appliedCount: 1, skippedKeys: [], mode: "gnm" });
    expect(influences).toEqual([0.7, 0.7]);
  });

  it("caps a raw jaw_drop weight written to the legacy jawOpen alias at MOUTH_OPEN_CAP", () => {
    const morphTargetInfluences = [0];
    const result = applyGnmExpressionWeightsToMorphDict(
      { jawOpen: 0 },
      morphTargetInfluences,
      { jaw_drop: 0.9 },
      { gnmExpressionMode: true },
    );
    expect(result).toEqual({ appliedCount: 1, skippedKeys: [], mode: "gnm" });
    expect(morphTargetInfluences[0]).toBe(MOUTH_OPEN_CAP);
  });

  it("applies index-bounds and finite checks to aliases, counting a channel only when a valid index is reached", () => {
    const morphTargetInfluences = [0.1, 0.2];
    const result = applyGnmExpressionWeightsToMorphDict(
      { jaw_drop: 99, lip_pressor_l: 0, brow_lower: 1.5 },
      morphTargetInfluences,
      { jaw_drop: 0.2, lip_press: 0.8, brow_lower: 0.5, cheek_raise: Number.NaN },
      { gnmExpressionMode: true },
    );
    // lip_press falls back to lip_pressor_l (its own key is absent); the rest reach nothing valid.
    expect(result).toEqual({ appliedCount: 1, skippedKeys: ["jaw_drop", "brow_lower", "cheek_raise"], mode: "gnm" });
    expect(morphTargetInfluences).toEqual([0.8, 0.2]);
  });

  it("does not write aliases when the channel's own key is present", () => {
    const morphTargetInfluences = [0, 0];
    const result = applyGnmExpressionWeightsToMorphDict(
      { jaw_drop: 0, jawOpen: 1 },
      morphTargetInfluences,
      { jaw_drop: 0.2 },
      { gnmExpressionMode: true },
    );
    expect(result).toEqual({ appliedCount: 1, skippedKeys: [], mode: "gnm" });
    expect(morphTargetInfluences).toEqual([0.2, 0]);
  });

  it("reports mode 'gnm' with zero applied when the mesh carries no usable dictionary", () => {
    const influences: number[] = [];
    const result = applyGnmExpressionWeightsToMorphDict({}, influences, { jaw_drop: 0.5 }, { gnmExpressionMode: true });
    expect(result).toEqual({ appliedCount: 0, skippedKeys: ["jaw_drop"], mode: "gnm" });
    expect(influences).toEqual([]);
  });
});
