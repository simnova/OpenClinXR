import { validateScenario } from "@openclinxr/shared-schemas";
import { describe, expect, it } from "vitest";
import { createEmptyScenarioDraft } from "./case-authoring-model.js";
import {
  buildNewCaseScenario,
  generateNewCaseScenarioId,
  listMissingNewCaseRequirements,
  NEW_CASE_OPENING_TRACE_TAG,
} from "./new-case-model.js";

const completeAnswers = {
  title: "62-year-old man with chest pain",
  clinicalObjectives: ["Elicit a focused chest pain history", "Request an ECG and escalate urgently"],
  environmentId: "ed_exam_bay_v1",
  patientName: "Robert Hayes",
  age: 62,
  demeanor: "anxious, protective of his chest",
  openingSentence: "It feels heavy, like someone is sitting on my chest.",
  hiddenFacts: ["Pain started while walking upstairs"],
  equipment: ["12-lead ECG machine", "bedside monitor"],
} as const;

describe("new case model", () => {
  it("builds a valid draft scenario from plain answers", () => {
    const scenario = buildNewCaseScenario(completeAnswers, { randomSuffix: "abc12345" });

    expect(validateScenario(scenario)).toEqual({ ok: true });
    expect(scenario.version).toBe(1);
    expect(scenario.status).toBe("draft");
    expect(scenario.title).toBe("62-year-old man with chest pain");
    expect(scenario.clinicalObjectives).toEqual([...completeAnswers.clinicalObjectives]);
    expect(scenario.equipment).toEqual([...completeAnswers.equipment]);

    const patient = scenario.actors[0];
    expect(patient?.role).toBe("patient");
    expect(patient?.actorId).toBe("actor_patient_1_v1");
    expect(patient?.displayName).toBe("Robert Hayes");
    expect(patient?.demeanor).toBe("anxious, protective of his chest");
    expect(patient?.openingUtterance).toBe("It feels heavy, like someone is sitting on my chest.");
    expect(patient?.hiddenFacts).toEqual(["Pain started while walking upstairs"]);
    expect(patient?.phenotype?.age).toBe(62);
  });

  it("keeps the empty-draft governance and review defaults verbatim", () => {
    const empty = createEmptyScenarioDraft();
    const scenario = buildNewCaseScenario(completeAnswers, { randomSuffix: "abc12345" });

    expect(scenario.governance).toEqual(empty.governance);
    expect(scenario.review).toEqual(empty.review);
    expect(scenario.governance.hiddenFactPolicy).toEqual({
      learnerView: "redact_hidden_facts",
      disclosureRequiresTrigger: true,
    });
    expect(scenario.governance.requiredReviewerRoles).toEqual([
      "clinician",
      "psychometrician",
      "legal",
      "simulation_qa",
    ]);
  });

  it("maps a registered environment id to its shell name and description", () => {
    const scenario = buildNewCaseScenario(completeAnswers, { randomSuffix: "abc12345" });

    expect(scenario.environment?.environmentId).toBe("ed_exam_bay_v1");
    expect(scenario.environment?.name.length).toBeGreaterThan(0);
    expect(scenario.environment?.description.length).toBeGreaterThan(0);
    expect(scenario.environment?.name).not.toBe("ed_exam_bay_v1");
  });

  it("generates a unique stable id from the title plus a suffix, once per creation", () => {
    const first = buildNewCaseScenario(completeAnswers, { randomSuffix: "aaa11111" });
    const second = buildNewCaseScenario(completeAnswers, { randomSuffix: "bbb22222" });

    expect(first.scenarioId).toBe("62_year_old_man_with_chest_pain_aaa11111_v1");
    expect(second.scenarioId).toBe("62_year_old_man_with_chest_pain_bbb22222_v1");
    expect(first.scenarioId).not.toBe(second.scenarioId);
    expect(first.scenarioId).not.toBe("new_case_v1");
  });

  it("preserves identity when retitling: a rebuild with the same scenarioId keeps it", () => {
    const created = buildNewCaseScenario(completeAnswers, { randomSuffix: "aaa11111" });
    const retitled = buildNewCaseScenario(
      { ...completeAnswers, title: "Renamed teaching case" },
      { scenarioId: created.scenarioId },
    );

    expect(retitled.title).toBe("Renamed teaching case");
    expect(retitled.scenarioId).toBe(created.scenarioId);
  });

  it("generates distinct ids for two creations with the same title by default", () => {
    const first = buildNewCaseScenario(completeAnswers);
    const second = buildNewCaseScenario(completeAnswers);

    expect(first.scenarioId).not.toBe(second.scenarioId);
    expect(validateScenario(first)).toEqual({ ok: true });
    expect(validateScenario(second)).toEqual({ ok: true });
  });

  it("sanitizes titles into schema-valid ids", () => {
    expect(generateNewCaseScenarioId("  Café — Chest Pain!! ", "X1")).toBe("caf_chest_pain_x1_v1");
    expect(generateNewCaseScenarioId("", "x1")).toBe("new_case_x1_v1");
    expect(generateNewCaseScenarioId("!!!", "x1")).toBe("new_case_x1_v1");
  });

  it("requires encounter_opening and gives it a matching rubric row", () => {
    const scenario = buildNewCaseScenario(completeAnswers, { randomSuffix: "abc12345" });

    expect(scenario.requiredTraceTags).toContain(NEW_CASE_OPENING_TRACE_TAG);
    expect(scenario.governance.safetyCriticalTraceTags).toEqual([NEW_CASE_OPENING_TRACE_TAG]);
    const openingRow = scenario.reviewRubric.find((row) => row.requiredTraceTags.includes(NEW_CASE_OPENING_TRACE_TAG));
    expect(openingRow).toBeDefined();
    expect(openingRow?.rubricId.length).toBeGreaterThan(0);
    expect(openingRow?.label.length).toBeGreaterThan(0);
  });

  it("never derives other safety-critical or required tags from answer text", () => {
    const scenario = buildNewCaseScenario(
      {
        ...completeAnswers,
        clinicalObjectives: ["Request an ECG and urgent escalation now", "ecg_request urgent_escalation"],
        openingSentence: "Please escalate urgently and request an ECG.",
      },
      { randomSuffix: "abc12345" },
    );

    expect(scenario.requiredTraceTags).toEqual([NEW_CASE_OPENING_TRACE_TAG]);
    expect(scenario.governance.safetyCriticalTraceTags).toEqual([NEW_CASE_OPENING_TRACE_TAG]);
    expect(scenario.reviewRubric.flatMap((row) => row.requiredTraceTags)).toEqual([NEW_CASE_OPENING_TRACE_TAG]);
  });

  it("trims blank answers and still validates with empty answers", () => {
    const scenario = buildNewCaseScenario(
      {
        title: "  ",
        clinicalObjectives: ["", "  "],
        environmentId: " ",
        patientName: "",
        demeanor: " ",
        openingSentence: "",
        hiddenFacts: ["", "  "],
        equipment: ["", " monitor "],
      },
      { randomSuffix: "abc12345" },
    );

    expect(validateScenario(scenario)).toEqual({ ok: true });
    expect(scenario.title).toBe("New Encounter Case");
    expect(scenario.clinicalObjectives).toEqual([]);
    expect(scenario.environment).toBeUndefined();
    expect(scenario.equipment).toEqual(["monitor"]);
    expect(scenario.actors[0]?.displayName).toBe("New Patient");
    expect(scenario.actors[0]?.openingUtterance).toBeUndefined();
    expect(scenario.actors[0]?.phenotype).toBeUndefined();
  });

  it("lists what a clinician still needs to add for the empty draft", () => {
    const missing = listMissingNewCaseRequirements(createEmptyScenarioDraft());

    expect(missing).toContain("Add at least one objective");
    expect(missing).toContain("Write the patient's first sentence");
    expect(missing).toContain("Add a case title");
    expect(missing).toContain("Add the patient's name");
    expect(missing).toContain("Choose a registered room for this case");
  });

  it("does not change empty-draft schema validity by listing missing items", () => {
    const empty = createEmptyScenarioDraft();

    expect(validateScenario(empty)).toEqual({ ok: true });
    expect(listMissingNewCaseRequirements(empty).length).toBeGreaterThan(0);
    expect(createEmptyScenarioDraft()).toEqual(empty);
  });

  it("reports nothing missing for a complete case", () => {
    const scenario = buildNewCaseScenario(completeAnswers, { randomSuffix: "abc12345" });

    expect(listMissingNewCaseRequirements(scenario)).toEqual([]);
  });

  it("reports only the items still missing for a partial case", () => {
    const scenario = buildNewCaseScenario(
      { ...completeAnswers, clinicalObjectives: [], openingSentence: " " },
      { randomSuffix: "abc12345" },
    );

    expect(listMissingNewCaseRequirements(scenario)).toEqual([
      "Add at least one objective",
      "Write the patient's first sentence",
    ]);
  });
});
