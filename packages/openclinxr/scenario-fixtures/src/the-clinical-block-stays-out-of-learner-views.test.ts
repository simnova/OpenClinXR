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
    expect(serialized).not.toContain("241");
    expect(serialized).not.toContain("247");
    expect(serialized).not.toContain("41.7");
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

  it("every built-in bank scenario stays valid and authors no clinical block", () => {
    for (const scenario of scenarioBank) {
      expect(validateScenario(scenario), scenario.scenarioId).toEqual({ ok: true });
      expect("clinical" in scenario, scenario.scenarioId).toBe(false);
    }
  });
});
