import { edChestPainScenario } from "@openclinxr/scenario-fixtures/ed-chest-pain";
import { stationContextForScenario } from "@openclinxr/xr-station";
import { describe, expect, it } from "vitest";
import { resolveLearnerExamScenarios, scenariosFromFixtureSequence } from "@openclinxr/xr-scene";

const MARKERS = [
  "CANARY-U6-HISTORY-11",
  "CANARY-U6-MEDS-22",
  "CANARY-U6-ALLERGIES-33",
  "CANARY-U6-EXAM-44",
  "CANARY-U6-TESTS-55",
];

const dialogue = { seeds: [{
  seedId: "onset", actorId: edChestPainScenario.actors[0]!.actorId, expectedTraceTags: ["onset"],
  utterancePhrases: ["When?"], safetyExpectation: "responds_from_visible_facts", caption: "CANARY-U6-REPLY",
}] };

const scenarioWithClinical = {
  ...edChestPainScenario,
  scenarioId: "authored_clinical_case_v1",
  status: "approved",
  review: { clinical: "approved", psychometric: "approved", legal: "approved", simulationQa: "approved" },
  clinical: {
    history: [MARKERS[0]],
    medications: [MARKERS[1]],
    allergies: [MARKERS[2]],
    initialVitals: { systolicMmHg: 241, heartRateBpm: 247, temperatureC: 41.7 },
    examination: [MARKERS[3]],
    investigations: [MARKERS[4]],
  },
};

function fetchReturning(bodyByUrlPart: (url: string) => unknown): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    return {
      ok: true,
      status: 200,
      json: async () => bodyByUrlPart(url),
    } as Response;
  }) as typeof fetch;
}

describe("the clinical block stays out of learner scenario copies (U6 secrecy)", () => {
  it("an API-authored scenario body is handed to learner assembly without its clinical block", async () => {
    const result = await resolveLearnerExamScenarios({
      baseUrl: "http://localhost:8787",
      blueprintId: "step2cs-seed",
      fetch: fetchReturning((url) =>
        url.includes("/station-run-queue")
          ? { stationQueue: [{ scenarioId: "authored_clinical_case_v1" }] }
          : { scenario: { ...scenarioWithClinical, dialogue } },
      ),
    });

    const record = result.scenarios.find((candidate) => candidate.scenarioId === "authored_clinical_case_v1");
    expect(record).toBeDefined();
    expect("clinical" in (record ?? {})).toBe(false);
    const serialized = JSON.stringify(result.scenarios);
    expect(serialized).not.toContain("CANARY-U6-REPLY");
    for (const marker of MARKERS) {
      expect(serialized).not.toContain(marker);
    }
    expect(serialized).not.toContain("247");
    expect(serialized).not.toContain("41.7");
  });

  it("a server learner-view body is accepted as authored and its chart text reaches the station context (U6b)", async () => {
    // The exact body shape the API now serves learner/no-role callers: no
    // clinical block, actors without hiddenFacts, one ready chart text field.
    const { clinical: _clinical, actors, ...rest } = scenarioWithClinical;
    const learnerViewBody = {
      ...rest,
      actors: actors.map(({ hiddenFacts: _hiddenFacts, ...actor }) => actor),
      chartInitialVitalsText: "HR 112 bpm",
    };
    const result = await resolveLearnerExamScenarios({
      baseUrl: "http://localhost:8787",
      blueprintId: "step2cs-seed",
      fetch: fetchReturning((url) =>
        url.includes("/station-run-queue")
          ? { stationQueue: [{ scenarioId: "authored_clinical_case_v1" }] }
          : { scenario: learnerViewBody },
      ),
    });

    const record = result.scenarios.find((candidate) => candidate.scenarioId === "authored_clinical_case_v1");
    expect(record).toBeDefined();
    expect(record?.bodySource).toBe("api_authored");
    expect(record?.["chartInitialVitalsText"]).toBe("HR 112 bpm");
    expect(JSON.stringify(result.scenarios)).not.toContain("CANARY-U6");

    const context = stationContextForScenario({
      scenarioId: "authored_clinical_case_v1",
      scenario: record as { status: string; chartInitialVitalsText?: string },
    });
    expect(context.initialVitals).toBe("HR 112 bpm");
    expect(context.presentedAsChartedVitals).toBe(true);
  });

  it("fixture-sequence copies carry no clinical block", () => {
    const scenarios = scenariosFromFixtureSequence(["ed_chest_pain_priority_v1"]);
    expect(scenarios).toHaveLength(1);
    for (const scenario of scenarios) {
      expect("clinical" in scenario).toBe(false);
    }
    expect(JSON.stringify(scenarios)).not.toContain("CANARY-U6");
  });

  it("the offline bank resolution carries no clinical block on any copy", async () => {
    const result = await resolveLearnerExamScenarios({ blueprintId: "step2cs-seed" });
    expect(result.scenarioSource).toBe("fixture_offline");
    for (const scenario of result.scenarios) {
      expect("clinical" in scenario).toBe(false);
    }
  });
});
