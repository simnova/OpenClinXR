import { validateScenario } from "@openclinxr/shared-schemas";
import { describe, expect, it } from "vitest";
import { edChestPainScenario } from "./ed-chest-pain-mod.js";
import { createLearnerScenarioView, evaluateScenarioBankMaturity } from "./scenario-bank-maturity.js";
import { scenarioBank } from "./scenario-bank-mod.js";

export const CLINICAL_MARKERS = {
  history: "CANARY-U6-HISTORY-11",
  medications: "CANARY-U6-MEDS-22",
  allergies: "CANARY-U6-ALLERGIES-33",
  examination: "CANARY-U6-EXAM-44",
  investigations: "CANARY-U6-TESTS-55",
} as const;

export const CLINICAL_VITALS_CANARY = {
  systolicMmHg: 241,
  diastolicMmHg: 147,
  heartRateBpm: 247,
  respiratoryRateBpm: 61,
  temperatureC: 41.7,
  spo2Percent: 83,
};

function scenarioWithClinicalMarkers() {
  return {
    ...edChestPainScenario,
    clinical: {
      history: [CLINICAL_MARKERS.history],
      medications: [CLINICAL_MARKERS.medications],
      allergies: [CLINICAL_MARKERS.allergies],
      initialVitals: { ...CLINICAL_VITALS_CANARY },
      examination: [CLINICAL_MARKERS.examination],
      investigations: [CLINICAL_MARKERS.investigations],
    },
  };
}

describe("the clinical block stays out of learner views (U6 secrecy)", () => {
  it("createLearnerScenarioView carries no clinical marker and no clinical key", () => {
    const scenario = scenarioWithClinicalMarkers();
    expect(validateScenario(scenario)).toEqual({ ok: true });

    const learner = createLearnerScenarioView(scenario);
    const serialized = JSON.stringify(learner);
    for (const marker of Object.values(CLINICAL_MARKERS)) {
      expect(serialized).not.toContain(marker);
    }
    // U6b: this fixture is APPROVED, so its canary vitals are released as the
    // one ready chart text field — and nowhere else in the view.
    expect(learner.chartInitialVitalsText).toBe(
      "BP 241/147 mmHg, HR 247 bpm, RR 61 breaths/min, Temp 41.7 °C, SpO2 83%",
    );
    const { chartInitialVitalsText: _chartText, ...withoutChartText } = learner;
    const withoutChartSerialized = JSON.stringify(withoutChartText);
    expect(withoutChartSerialized).not.toContain("241");
    expect(withoutChartSerialized).not.toContain("247");
    expect(withoutChartSerialized).not.toContain("41.7");
    expect(serialized).not.toContain('"clinical":{');
    expect("clinical" in learner).toBe(false);
    // The learner view still carries the ordinary case content.
    expect(learner.scenarioId).toBe(edChestPainScenario.scenarioId);
    expect(learner.clinicalObjectives).toEqual(edChestPainScenario.clinicalObjectives);
  });

  it("the scenario-bank maturity report (a bank copy) carries no clinical marker", () => {
    const report = evaluateScenarioBankMaturity([scenarioWithClinicalMarkers()]);
    const serialized = JSON.stringify(report);
    for (const marker of Object.values(CLINICAL_MARKERS)) {
      expect(serialized).not.toContain(marker);
    }
    expect(serialized).not.toContain("247");
  });

  it("an approved case's learner view carries ready chart vitals text and never the block (U6b)", () => {
    const approved = {
      ...scenarioWithClinicalMarkers(),
      status: "approved" as const,
      clinical: { initialVitals: { heartRateBpm: 112 } },
    };
    expect(validateScenario(approved)).toEqual({ ok: true });

    const learner = createLearnerScenarioView(approved);
    expect(learner.chartInitialVitalsText).toBe("HR 112 bpm");
    expect("clinical" in learner).toBe(false);
    expect(JSON.stringify(learner)).not.toContain("CANARY-U6");
    for (const actor of learner.actors) {
      expect("hiddenFacts" in actor).toBe(false);
    }
    // Rubric, timed events and trace lines stay: learner code reads them
    // (exam-assembly tag coverage, xr-runtime-state objective/scheduled actor).
    expect(learner.reviewRubric).toEqual(approved.reviewRubric);
    expect(learner.eventSchedule).toEqual(approved.eventSchedule);
    expect(learner.requiredTraceTags).toEqual(approved.requiredTraceTags);
  });

  it("a draft case's learner view carries no chart vitals text (U6b)", () => {
    const draft = {
      ...scenarioWithClinicalMarkers(),
      status: "draft" as const,
      clinical: { initialVitals: { heartRateBpm: 112 } },
    };
    const learner = createLearnerScenarioView(draft);
    expect("chartInitialVitalsText" in learner).toBe(false);
    expect(JSON.stringify(learner)).not.toContain("112");
  });

  it("manual rubric rows are left out of the learner view; tagged rows stay (U6c)", () => {
    const marked = {
      ...scenarioWithClinicalMarkers(),
      status: "draft" as const,
      reviewRubric: [
        ...edChestPainScenario.reviewRubric,
        { rubricId: "canary_manual_row", label: "CANARY-U6C-RUBRIC-MANUAL-77", requiredTraceTags: [] },
        {
          rubricId: "canary_tagged_row",
          label: "CANARY-U6C-RUBRIC-TAGGED-88",
          requiredTraceTags: [edChestPainScenario.reviewRubric[0]?.requiredTraceTags[0] ?? "ecg_request"],
        },
      ],
    };
    expect(validateScenario(marked)).toEqual({ ok: true });

    const learner = createLearnerScenarioView(marked);
    const serialized = JSON.stringify(learner);
    expect(serialized).not.toContain("CANARY-U6C-RUBRIC-MANUAL-77");
    expect(serialized).toContain("CANARY-U6C-RUBRIC-TAGGED-88");
    expect(learner.reviewRubric).toEqual(marked.reviewRubric.filter((row) => row.requiredTraceTags.length > 0));
  });

  it("a draft carrying a forged chart text field does not leak it (U6c)", () => {
    const forged = {
      ...scenarioWithClinicalMarkers(),
      status: "draft" as const,
      chartInitialVitalsText: "CANARY-U6C-FORGED-CHART",
    };
    const learner = createLearnerScenarioView(forged as never);
    expect("chartInitialVitalsText" in learner).toBe(false);
    expect(JSON.stringify(learner)).not.toContain("CANARY-U6C-FORGED-CHART");
  });

  it("an approved case charts its own vitals, never a chart text field sent with it", () => {
    const forged = {
      ...scenarioWithClinicalMarkers(),
      status: "approved" as const,
      chartInitialVitalsText: "CANARY-FORGED-ON-APPROVED",
    };
    const learner = createLearnerScenarioView(forged as never);
    expect(learner.chartInitialVitalsText).toContain("HR ");
    expect(JSON.stringify(learner)).not.toContain("CANARY-FORGED-ON-APPROVED");
  });

  it("an approved case with no clinical block carries no chart vitals text (U6b)", () => {
    const approved = { ...edChestPainScenario, status: "approved" as const };
    const learner = createLearnerScenarioView(approved);
    expect("chartInitialVitalsText" in learner).toBe(false);
  });

  it("random-once selection provenance stays out of the learner view (U9)", () => {
    const marked = {
      ...edChestPainScenario,
      actors: edChestPainScenario.actors.map((actor) =>
        actor.role === "patient"
          ? {
              ...actor,
              phenotype: {
                ...(actor.phenotype ?? {}),
                skin_tone_selection_seed: "CANARY-U9-SEED-99",
                skin_tone_selection_note: "chosen at random",
                ancestry_selection_seed: "CANARY-U9-ANCESTRY-88",
                ancestry_selection_note: "CANARY-U9-ANCESTRY-NOTE-77",
                hair_pigment: {
                  model: "principled-melanin-v1" as const,
                  melanin: 0.5,
                  melanin_redness: 0.5,
                  selection_seed: "CANARY-U9-PIGMENT-66",
                  selection_note: "CANARY-U9-PIGMENT-NOTE-55",
                },
              },
            }
          : actor,
      ),
    };
    expect(validateScenario(marked)).toEqual({ ok: true });

    const learner = createLearnerScenarioView(marked);
    const serialized = JSON.stringify(learner);
    for (const canary of ["CANARY-U9-SEED-99", "CANARY-U9-ANCESTRY-88", "CANARY-U9-ANCESTRY-NOTE-77", "CANARY-U9-PIGMENT-66", "CANARY-U9-PIGMENT-NOTE-55", "chosen at random"]) {
      expect(serialized).not.toContain(canary);
    }
    // The appearance itself still rides along; only the provenance is stripped.
    const patient = learner.actors.find((actor) => actor.role === "patient");
    expect(patient?.phenotype?.skin_tone).toBe("warm_medium");
    expect(patient?.phenotype?.hair_pigment).toEqual({
      model: "principled-melanin-v1",
      melanin: 0.5,
      melanin_redness: 0.5,
    });
    // The authored scenario is untouched (review identity follows the scenario).
    const authoredPatient = marked.actors.find((actor) => actor.role === "patient");
    expect(authoredPatient?.phenotype?.skin_tone_selection_seed).toBe("CANARY-U9-SEED-99");
  });

  it("every built-in bank scenario stays valid and authors no clinical block", () => {
    for (const scenario of scenarioBank) {
      expect(validateScenario(scenario), scenario.scenarioId).toEqual({ ok: true });
      expect("clinical" in scenario, scenario.scenarioId).toBe(false);
    }
  });
});
