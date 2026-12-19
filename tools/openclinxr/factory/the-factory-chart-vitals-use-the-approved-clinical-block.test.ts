import { describe, expect, it } from "vitest";
import { factoryResolveInitialVitals } from "./generated-ed-station-runtime-bundle.js";

const VITALS = {
  systolicMmHg: 152,
  diastolicMmHg: 92,
  heartRateBpm: 118,
  respiratoryRateBpm: 28,
  temperatureC: 38.4,
  spo2Percent: 89,
};

describe("factory chart vitals from the clinical block (U6)", () => {
  it("an approved case charts its authored first vitals with units", () => {
    const resolved = factoryResolveInitialVitals("authored_breathlessness_v1", {
      status: "approved",
      clinical: { initialVitals: VITALS },
    });
    expect(resolved.initialVitals).toContain("152/92 mmHg");
    expect(resolved.initialVitals).toContain("118");
    expect(resolved.initialVitals).toContain("89%");
    expect(resolved.initialVitalsAuthorship).toBe("authored_reviewed");
  });

  it("formats the chart text exactly as the shared formatter does (pinned here and in xr-station)", () => {
    const resolved = factoryResolveInitialVitals("authored_breathlessness_v1", {
      status: "approved",
      clinical: { initialVitals: VITALS },
    });
    expect(resolved.initialVitals).toBe(
      "BP 152/92 mmHg, HR 118 bpm, RR 28 breaths/min, Temp 38.4 °C, SpO2 89%",
    );
  });

  it("a draft case behaves as today: clinical vitals are not charted", () => {
    const resolved = factoryResolveInitialVitals("authored_breathlessness_v1", {
      status: "draft",
      clinical: { initialVitals: VITALS },
    });
    expect(resolved.initialVitals).toBe("Not charted — obtain vitals during the encounter");
    expect(resolved.initialVitalsAuthorship).toBe("unauthored");
  });

  it("missing values stay not charted and nothing is invented", () => {
    const resolved = factoryResolveInitialVitals("authored_breathlessness_v1", {
      status: "approved",
      clinical: { initialVitals: { spo2Percent: 89 } },
    });
    expect(resolved.initialVitals).toContain("89%");
    expect(resolved.initialVitals).not.toContain("mmHg");

    const none = factoryResolveInitialVitals("authored_breathlessness_v1", {
      status: "approved",
      clinical: {},
    });
    expect(none.initialVitals).toBe("Not charted — obtain vitals during the encounter");
  });

  it("a learner view's ready chart text charts for an approved case (U6b)", () => {
    const resolved = factoryResolveInitialVitals("authored_breathlessness_v1", {
      status: "approved",
      chartInitialVitalsText: "HR 112 bpm",
    });
    expect(resolved.initialVitals).toBe("HR 112 bpm");
    expect(resolved.initialVitalsAuthorship).toBe("authored_reviewed");
  });

  it("a learner view's chart text is ignored for a draft case (U6b)", () => {
    const resolved = factoryResolveInitialVitals("authored_breathlessness_v1", {
      status: "draft",
      chartInitialVitalsText: "HR 112 bpm",
    });
    expect(resolved.initialVitals).toBe("Not charted — obtain vitals during the encounter");
    expect(resolved.initialVitalsAuthorship).toBe("unauthored");
  });

  it("legacy hardcoded readings keep their exact behaviour", () => {
    expect(factoryResolveInitialVitals("ed_chest_pain_priority_v1").initialVitals).toBe(
      "BP 152/92, HR 104, RR 20, SpO2 96%",
    );
    expect(factoryResolveInitialVitals("peds_asthma_parent_anxiety_v1").initialVitalsAuthorship).toBe(
      "legacy_hardcoded_unreviewed",
    );
  });
});
