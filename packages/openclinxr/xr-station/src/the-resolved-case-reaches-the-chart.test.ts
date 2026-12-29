import { describe, expect, it } from "vitest";
import { stationContextForScenario } from "@openclinxr/xr-station";

// The chart-fields resolver is reached through the published station context,
// which carries its chief-concern fields verbatim. Same inputs, same values.
function chartFieldsForScenario(
  scenarioId: string,
  scenario?: Parameters<typeof stationContextForScenario>[0]["scenario"],
) {
  const context = stationContextForScenario({ scenarioId, scenario });
  return {
    chiefConcern: context.chiefConcern,
    chiefConcernAuthorship: context.chiefConcernAuthorship,
    chiefConcernEhrRowLabel: context.chiefConcernEhrRowLabel,
  };
}

/**
 * U7 — one resolved case object reaches every chart/title reader.
 *
 * Known-good: vitals already chart from a passed approved scenario (U6b),
 * and the built-in bank cases chart from the bank lookup.
 * Broken link (elephant §1 "Chart and speech"): chief concern and the
 * title consulted only the fixture bank, so an approved authored case
 * not in the bank showed "Not charted" and an id-mangled title in the
 * room while its vitals (when passed) charted correctly.
 */
const AUTHORED_ID = "authored_breathlessness_v1";
const resolvedCase = {
  status: "approved",
  title: "67-year-old man with acute breathlessness",
  chartInitialVitalsText: "HR 112 bpm",
  actors: [
    {
      actorId: "patient_james_okafor_v1",
      role: "patient",
      displayName: "James Okafor",
      openingUtterance: "Doctor, I have been wheezing all night",
    },
    {
      actorId: "nurse_lee_v1",
      role: "nurse",
      displayName: "Nurse Lee",
      openingUtterance: "Observations are running.",
    },
  ],
};

describe("the resolved case reaches the chart (U7)", () => {
  it("an approved authored case not in the bank charts its own title, chief concern and vitals — nothing from the chest pain case", () => {
    const context = stationContextForScenario({
      scenarioId: AUTHORED_ID,
      scenario: resolvedCase,
      bundleMismatch: true,
    });
    expect(context.title).toBe("67-year-old man with acute breathlessness");
    expect(context.chiefConcern).toBe("Doctor, I have been wheezing all night");
    expect(context.chiefConcernAuthorship).toBe("authored_patient_voice");
    expect(context.initialVitals).toBe("HR 112 bpm");
    expect(context.presentedAsChartedVitals).toBe(true);
    const serialized = JSON.stringify(context);
    expect(serialized).not.toContain("Robert Hayes");
    expect(serialized).not.toContain("sitting on my chest");
    expect(serialized).not.toContain("ED Chest Pain");
    expect(serialized).not.toContain("152/92");
  });

  it("the room panel note says the room and people are placeholders when the bundle does not belong to the case", () => {
    const context = stationContextForScenario({
      scenarioId: AUTHORED_ID,
      scenario: resolvedCase,
      bundleMismatch: true,
    });
    expect(context.bundlePlaceholderNote).toBe("Room and people are placeholders for this case");
  });

  it("a matched bundle keeps the runtime title and carries no placeholder note (built-in behaviour unchanged)", () => {
    const context = stationContextForScenario({
      scenarioId: "ed_chest_pain_priority_v1",
      runtimeContext: {
        title: "ED Chest Pain With Nurse Interruption And Family Pressure",
        subtitle: "Curtained ED bay",
        chiefConcern: "runtime chest text must not pass through",
        interruption: "runtime interruption must not pass through",
        stageAriaLabel: "stage",
        canvasAriaLabel: "canvas",
      },
      bundleMismatch: false,
    });
    expect(context.title).toBe("ED Chest Pain With Nurse Interruption And Family Pressure");
    expect(context.bundlePlaceholderNote).toBeUndefined();
    expect(context.chiefConcern).toBe("It feels heavy, like someone is sitting on my chest.");
    expect(context.initialVitals).toBe("BP 152/92, HR 104, RR 20, SpO2 96%");
  });

  it("missing fields on the resolved case stay not charted / id-derived, never filled from a built-in case", () => {
    const context = stationContextForScenario({
      scenarioId: AUTHORED_ID,
      scenario: { status: "approved" },
      bundleMismatch: true,
    });
    expect(context.title).toBe("Authored Breathlessness");
    expect(context.chiefConcern).toBe("Not charted — obtain chief concern during the encounter");
    expect(context.chiefConcernAuthorship).toBe("unauthored");
    expect(context.initialVitals).toBe("Not charted — obtain vitals during the encounter");
    expect(context.presentedAsChartedVitals).toBe(false);
  });

  it("U7b: a resolved authored case shows its own room name and setting, never the scenario-bank sentence", () => {
    const context = stationContextForScenario({
      scenarioId: AUTHORED_ID,
      scenario: {
        ...resolvedCase,
        environment: { name: "Respiratory clinic room", description: "A quiet clinic room with space for a nebuliser." },
      },
      bundleMismatch: true,
    });
    expect(context.subtitle).toBe("Respiratory clinic room — A quiet clinic room with space for a nebuliser.");
    expect(context.subtitle).not.toContain("Scenario-bank generated encounter");
  });

  it("U7b: a resolved authored case with no room leaves the subtitle out", () => {
    const context = stationContextForScenario({
      scenarioId: AUTHORED_ID,
      scenario: resolvedCase,
      bundleMismatch: true,
    });
    expect(context.subtitle).toBe("");
  });

  it("U7b: built-in cases get a plain sentence instead of the scenario-bank text, in both branches", () => {
    const mismatched = stationContextForScenario({
      scenarioId: AUTHORED_ID,
      bundleMismatch: true,
    });
    expect(mismatched.subtitle).toBe("This encounter uses a generated room.");

    const matched = stationContextForScenario({
      scenarioId: "ed_chest_pain_priority_v1",
      runtimeContext: {
        title: "ED Chest Pain With Nurse Interruption And Family Pressure",
        subtitle: "Scenario-bank generated encounter with actor, room prop, equipment, and dialogue evidence selected by runtime bundle.",
        chiefConcern: "runtime chest text must not pass through",
        interruption: "runtime interruption must not pass through",
        stageAriaLabel: "stage",
        canvasAriaLabel: "canvas",
      },
      bundleMismatch: false,
    });
    expect(matched.subtitle).toBe("This encounter uses a generated room.");
  });

  it("resolveChartFieldsForScenario reads the passed case's patient opening instead of the bank", () => {
    const fields = chartFieldsForScenario(AUTHORED_ID, resolvedCase);
    expect(fields.chiefConcern).toBe("Doctor, I have been wheezing all night");
    expect(fields.chiefConcernEhrRowLabel).toBe("Chief concern");

    const bank = chartFieldsForScenario("ed_chest_pain_priority_v1");
    expect(bank.chiefConcern).toBe("It feels heavy, like someone is sitting on my chest.");
  });

  it("a resolved case with no patient opening charts not charted, not the bank's opening", () => {
    const noPatientOpening = {
      actors: [{ actorId: "nurse_lee_v1", role: "nurse", displayName: "Nurse Lee" }],
    };
    const fields = chartFieldsForScenario(AUTHORED_ID, noPatientOpening);
    expect(fields.chiefConcern).toBe("Not charted — obtain chief concern during the encounter");
    expect(fields.chiefConcernAuthorship).toBe("unauthored");
  });
});
