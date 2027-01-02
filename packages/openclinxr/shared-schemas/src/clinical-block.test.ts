import { describe, expect, it } from "vitest";
import { validateScenario } from "@openclinxr/shared-schemas";

function scenarioWith(extra: Record<string, unknown>) {
  return {
    scenarioId: "breathlessness_case_v1",
    version: 1,
    title: "68-year-old man with acute breathlessness",
    status: "draft",
    review: { clinical: "draft", psychometric: "draft", legal: "draft", simulationQa: "draft" },
    clinicalObjectives: ["Assess breathlessness severity"],
    actors: [{ actorId: "patient_v1", role: "patient", displayName: "James Okafor" }],
    requiredTraceTags: ["encounter_opening"],
    eventSchedule: [],
    reviewRubric: [{ rubricId: "encounter_opening", label: "Patient opening", requiredTraceTags: ["encounter_opening"] }],
    governance: {
      scoreUseLabel: "formative_local_only",
      syntheticCaseDisclosure: "Synthetic training case for local formative review only.",
      validationStage: "stage_0_synthetic_draft",
      validationLimitations: ["No outcomes validity evidence yet."],
      requiredReviewerRoles: ["clinician"],
      sourceIds: ["src-test"],
      safetyCriticalTraceTags: ["encounter_opening"],
      hiddenFactPolicy: { learnerView: "redact_hidden_facts", disclosureRequiresTrigger: true },
    },
    ...extra,
  };
}

const FULL_CLINICAL = {
  history: ["Wheeze overnight; blue inhaler not helping"],
  medications: ["Salbutamol reliever inhaler, used twice last night"],
  allergies: ["Penicillin — rash"],
  initialVitals: {
    systolicMmHg: 138,
    diastolicMmHg: 84,
    heartRateBpm: 112,
    respiratoryRateBpm: 26,
    temperatureC: 37.8,
    spo2Percent: 92,
  },
  examination: ["Fine crackles at both bases"],
  investigations: ["ECG requested — sinus tachycardia"],
};

describe("the clinical block (U6)", () => {
  it("accepts the full clinical block exactly as authored", () => {
    expect(validateScenario(scenarioWith({ clinical: FULL_CLINICAL }))).toEqual({ ok: true });
  });

  it("accepts a case with no clinical block: absent means not written", () => {
    expect(validateScenario(scenarioWith({}))).toEqual({ ok: true });
  });

  it("accepts each clinical part on its own", () => {
    for (const part of ["history", "medications", "allergies", "examination", "investigations", "diagnosis"] as const) {
      expect(validateScenario(scenarioWith({ clinical: { [part]: ["one line"] } })).ok).toBe(true);
    }
    expect(validateScenario(scenarioWith({ clinical: { initialVitals: { spo2Percent: 94 } } })).ok).toBe(true);
  });

  it("refuses blank entries in clinical lists with a plain message", () => {
    const result = validateScenario(scenarioWith({ clinical: { history: ["real history", "   "] } }));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join(" ")).toContain("history");
      expect(result.errors.join(" ")).toMatch(/blank|empty|non-empty|nonblank/i);
    }
  });

  it("refuses out-of-range vital signs with a plain message naming the range", () => {
    const result = validateScenario(
      scenarioWith({ clinical: { initialVitals: { heartRateBpm: 999, temperatureC: 41.7, spo2Percent: 140 } } }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      const text = result.errors.join(" ");
      expect(text).toContain("heartRateBpm");
      expect(text).toMatch(/250|between|maximum|at most/i);
    }
  });

  it("refuses an implausible temperature below the plausible range", () => {
    const result = validateScenario(scenarioWith({ clinical: { initialVitals: { temperatureC: 12 } } }));
    expect(result.ok).toBe(false);
  });

  it("allows a manually scored good-performance rubric row with no required trace tags", () => {
    const scenario = scenarioWith({});
    scenario.reviewRubric.push({
      rubricId: "good_performance_scores_by_hand",
      label: "Scores this by hand",
      requiredTraceTags: [],
    });
    expect(validateScenario(scenario)).toEqual({ ok: true });
  });
});
