import { describe, expect, it } from "vitest";
import { stationContextForScenario } from "@openclinxr/xr-station";

// The vitals resolver is reached through the published station context, which
// carries its fields verbatim (initialVitals/initialVitalsAuthorship/
// presentedAsChartedVitals/vitalsEhrRowLabel). Same inputs, same expected values.
function initialVitalsForScenario(
  scenarioId: string,
  scenario?: Parameters<typeof stationContextForScenario>[0]["scenario"],
) {
  const context = stationContextForScenario({ scenarioId, scenario });
  return {
    rawValue: context.initialVitals,
    authorshipStatus: context.initialVitalsAuthorship,
    presentedAsChartedVitals: context.presentedAsChartedVitals,
    ehrRowLabel: context.vitalsEhrRowLabel,
  };
}

const VITALS = {
  systolicMmHg: 152,
  diastolicMmHg: 92,
  heartRateBpm: 118,
  respiratoryRateBpm: 28,
  temperatureC: 38.4,
  spo2Percent: 89,
};

describe("chart vitals from the clinical block (U6)", () => {
  it("an approved case charts its authored first vitals with units", () => {
    const resolved = initialVitalsForScenario("authored_breathlessness_v1", {
      status: "approved",
      clinical: { initialVitals: VITALS },
    });
    expect(resolved.rawValue).toBe(
      "BP 152/92 mmHg, HR 118 bpm, RR 28 breaths/min, Temp 38.4 °C, SpO2 89%",
    );
    expect(resolved.authorshipStatus).toBe("authored_reviewed");
    expect(resolved.presentedAsChartedVitals).toBe(true);
    expect(resolved.ehrRowLabel).toBe("Initial vitals");
  });

  it("a draft case behaves as today: its clinical vitals are not charted", () => {
    const resolved = initialVitalsForScenario("authored_breathlessness_v1", {
      status: "draft",
      clinical: { initialVitals: VITALS },
    });
    expect(resolved.rawValue).toBe("Not charted — obtain vitals during the encounter");
    expect(resolved.authorshipStatus).toBe("unauthored");
    expect(resolved.presentedAsChartedVitals).toBe(false);
  });

  it("missing values stay not charted and nothing is invented for the rest", () => {
    const resolved = initialVitalsForScenario("authored_breathlessness_v1", {
      status: "approved",
      clinical: { initialVitals: { spo2Percent: 89 } },
    });
    expect(resolved.rawValue).toContain("89%");
    expect(resolved.rawValue).not.toContain("mmHg");
    expect(resolved.rawValue).not.toContain("bpm");

    const none = initialVitalsForScenario("authored_breathlessness_v1", {
      status: "approved",
      clinical: {},
    });
    expect(none.rawValue).toBe("Not charted — obtain vitals during the encounter");
    expect(none.presentedAsChartedVitals).toBe(false);
  });

  it("legacy hardcoded readings keep their exact behaviour for bank cases", () => {
    const resolved = initialVitalsForScenario("ed_chest_pain_priority_v1");
    expect(resolved.rawValue).toBe("BP 152/92, HR 104, RR 20, SpO2 96%");
    expect(resolved.authorshipStatus).toBe("legacy_hardcoded_unreviewed");
  });

  it("a learner view's ready chart text charts for an approved case (U6b)", () => {
    const resolved = initialVitalsForScenario("authored_breathlessness_v1", {
      status: "approved",
      chartInitialVitalsText: "HR 112 bpm",
    });
    expect(resolved.rawValue).toBe("HR 112 bpm");
    expect(resolved.authorshipStatus).toBe("authored_reviewed");
    expect(resolved.presentedAsChartedVitals).toBe(true);
  });

  it("a learner view's chart text is ignored for a draft case (U6b)", () => {
    const resolved = initialVitalsForScenario("authored_breathlessness_v1", {
      status: "draft",
      chartInitialVitalsText: "HR 112 bpm",
    });
    expect(resolved.rawValue).toBe("Not charted — obtain vitals during the encounter");
    expect(resolved.presentedAsChartedVitals).toBe(false);
  });

  it("the station context carries the learner view's chart text end to end (U6b)", () => {
    const context = stationContextForScenario({
      scenarioId: "authored_breathlessness_v1",
      scenario: { status: "approved", chartInitialVitalsText: "HR 112 bpm" },
    });
    expect(context.initialVitals).toBe("HR 112 bpm");
    expect(context.initialVitalsAuthorship).toBe("authored_reviewed");
    expect(context.presentedAsChartedVitals).toBe(true);
    expect(context.vitalsEhrRowLabel).toBe("Initial vitals");
  });

  it("the station context the learner reads in the room carries the approved vitals", () => {
    const context = stationContextForScenario({
      scenarioId: "authored_breathlessness_v1",
      scenario: { status: "approved", clinical: { initialVitals: VITALS } },
    });
    expect(context.initialVitals).toContain("152/92 mmHg");
    expect(context.initialVitalsAuthorship).toBe("authored_reviewed");
    expect(context.presentedAsChartedVitals).toBe(true);
    expect(context.vitalsEhrRowLabel).toBe("Initial vitals");
  });
});
