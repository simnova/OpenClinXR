import { edChestPainScenario } from "@openclinxr/scenario-fixtures/ed-chest-pain";
import type { Scenario } from "@openclinxr/shared-schemas";
import { validateScenario } from "@openclinxr/shared-schemas";
import { describe, expect, it } from "vitest";
import { factoryStationSchemas } from "@openclinxr/factory-station-core/catalog";
import { createEmptyScenarioDraft } from "@openclinxr/case-authoring";
import {
  APPEARANCE_SEX_OPTIONS,
  appearanceAnswersOfPhenotype,
  appearanceFactsOf,
  applyNewCaseAnswersToScenario,
  assessPatientAppearance,
  buildNewCaseScenario,
  fillAppearanceAnswersFromSeed,
  generateNewCaseScenarioId,
  listMissingNewCaseRequirements,
  NEW_CASE_OPENING_TRACE_TAG,
  type NewCaseAnswers,
  reconcileAppearanceForAgeChange,
  reconcileGoodPerformanceRubric,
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

  // ED bank fixture as a reopened draft: nurse first, patient second, so any
  // actor-zero shortcut reads the nurse's answers instead of the patient's.
  function loadedEdDraft(): Scenario {
    const patient = edChestPainScenario.actors.find((actor) => actor.role === "patient");
    const nurse = edChestPainScenario.actors.find((actor) => actor.role === "nurse");
    const family = edChestPainScenario.actors.find((actor) => actor.role === "family");
    if (!patient || !nurse || !family) {
      throw new Error("ED fixture must carry patient, nurse and family actors");
    }
    return {
      ...edChestPainScenario,
      version: 2,
      status: "draft",
      review: { clinical: "draft", psychometric: "draft", legal: "rejected", simulationQa: "draft" },
      actors: [nurse, patient, family],
    };
  }

  function answersFromLoaded(loaded: Scenario, overrides: Partial<NewCaseAnswers> = {}): NewCaseAnswers {
    const patient = loaded.actors.find((actor) => actor.role === "patient");
    if (!patient || !loaded.environment) {
      throw new Error("loaded case must carry a patient and a room");
    }
    return {
      title: loaded.title,
      clinicalObjectives: [...loaded.clinicalObjectives],
      environmentId: loaded.environment.environmentId,
      patientName: patient.displayName,
      ...(typeof patient.phenotype?.age === "number" ? { age: patient.phenotype.age } : {}),
      demeanor: patient.demeanor ?? "",
      openingSentence: patient.openingUtterance ?? "",
      hiddenFacts: [...(patient.hiddenFacts ?? [])],
      equipment: [...(loaded.equipment ?? [])],
      ...overrides,
    };
  }

  it("editing a reopened draft changes only the fields the author changed", () => {
    const loaded = loadedEdDraft();
    const edited = applyNewCaseAnswersToScenario(
      loaded,
      answersFromLoaded(loaded, { title: "ED chest pain, retitled for teaching" }),
    );

    expect(validateScenario(edited)).toEqual({ ok: true });
    expect(edited).toEqual({ ...loaded, title: "ED chest pain, retitled for teaching" });
  });

  it("keeps the loaded version and review state when the case is still a draft", () => {
    const loaded = loadedEdDraft();
    const edited = applyNewCaseAnswersToScenario(
      loaded,
      answersFromLoaded(loaded, { title: "Still the same draft version" }),
    );

    expect(edited.version).toBe(2);
    expect(edited.status).toBe("draft");
    expect(edited.review).toEqual(loaded.review);
  });

  it("starts the new draft at stage 0, without the approved version's basis", () => {
    const base = loadedEdDraft();
    const loaded = {
      ...base,
      version: 1,
      status: "approved",
      review: { clinical: "approved", psychometric: "approved", legal: "approved", simulationQa: "approved" },
      governance: { ...base.governance, validationStage: "stage_1_expert_reviewed", validationStageBasis: { from: "reviews" } },
    } as unknown as Scenario;
    const edited = applyNewCaseAnswersToScenario(loaded, answersFromLoaded(loaded, {}));

    expect(edited.governance.validationStage).toBe("stage_0_synthetic_draft");
    expect(edited.governance).not.toHaveProperty("validationStageBasis");
    expect(loaded.governance.validationStage).toBe("stage_1_expert_reviewed");
  });

  it("starts a new draft version instead of saving over an approved case", () => {
    const loaded: Scenario = {
      ...loadedEdDraft(),
      version: 1,
      status: "approved",
      review: { clinical: "approved", psychometric: "approved", legal: "approved", simulationQa: "approved" },
    };
    const edited = applyNewCaseAnswersToScenario(
      loaded,
      answersFromLoaded(loaded, { title: "New draft from the approved case" }),
    );

    expect(validateScenario(edited)).toEqual({ ok: true });
    expect(edited).toEqual({
      ...loaded,
      title: "New draft from the approved case",
      governance: { ...loaded.governance, validationStage: "stage_0_synthetic_draft" },
      version: 2,
      status: "draft",
      review: { clinical: "draft", psychometric: "draft", legal: "draft", simulationQa: "draft" },
    });
  });

  it("starts a new draft version instead of saving over a case in review", () => {
    const loaded: Scenario = {
      ...loadedEdDraft(),
      status: "draft",
      review: { clinical: "in_review", psychometric: "draft", legal: "draft", simulationQa: "draft" },
    };
    const edited = applyNewCaseAnswersToScenario(
      loaded,
      answersFromLoaded(loaded, { title: "New draft from the case in review" }),
    );

    expect(edited.version).toBe(3);
    expect(edited.status).toBe("draft");
    expect(edited.review).toEqual({
      clinical: "draft",
      psychometric: "draft",
      legal: "draft",
      simulationQa: "draft",
    });
    expect(edited.title).toBe("New draft from the case in review");
  });

  it("clearing equipment and hidden facts in an edit removes them, changing nothing else", () => {
    const loaded = loadedEdDraft();
    const edited = applyNewCaseAnswersToScenario(
      loaded,
      answersFromLoaded(loaded, { equipment: [], hiddenFacts: [] }),
    );

    expect(edited.equipment).toBeUndefined();
    const patient = edited.actors.find((actor) => actor.role === "patient");
    expect(patient?.hiddenFacts).toBeUndefined();
    const nurse = edited.actors.find((actor) => actor.role === "nurse");
    expect(nurse).toEqual(loaded.actors.find((actor) => actor.role === "nurse"));
  });

  it("clearing the room on a reopened case removes the old room and counts as missing", () => {
    const loaded = loadedEdDraft();
    const edited = applyNewCaseAnswersToScenario(
      loaded,
      answersFromLoaded(loaded, { environmentId: undefined }),
    );

    expect(edited.environment).toBeUndefined();
    expect(listMissingNewCaseRequirements(edited)).toContain("Choose a registered room for this case");
    expect({ ...edited, environment: loaded.environment }).toEqual(loaded);
  });

  it("changing the patient's age keeps the rest of the patient's phenotype", () => {
    const loaded = loadedEdDraft();
    const patient = loaded.actors.find((actor) => actor.role === "patient");
    const edited = applyNewCaseAnswersToScenario(loaded, answersFromLoaded(loaded, { age: 63 }));

    const editedPatient = edited.actors.find((actor) => actor.role === "patient");
    expect(editedPatient?.phenotype).toEqual({ ...(patient?.phenotype ?? {}), age: 63 });
    expect(editedPatient?.ttsVoice).toBe(patient?.ttsVoice);
  });

  const FULL_CLINICAL = {
    history: ["Wheeze overnight; blue inhaler not helping", ""],
    medications: ["Salbutamol reliever, used twice last night"],
    allergies: ["Penicillin — rash"],
    initialVitals: { systolicMmHg: 138, diastolicMmHg: 84, heartRateBpm: 112, respiratoryRateBpm: 26, temperatureC: 37.8, spo2Percent: 92 },
    examination: ["Fine crackles at both bases"],
    investigations: ["ECG requested — sinus tachycardia"],
  } as const;

  it("builds the clinical block from plain answers, cleaned, and it validates", () => {
    const scenario = buildNewCaseScenario(
      { ...completeAnswers, clinical: FULL_CLINICAL },
      { randomSuffix: "abc12345" },
    );
    expect(validateScenario(scenario)).toEqual({ ok: true });
    expect(scenario.clinical?.history).toEqual(["Wheeze overnight; blue inhaler not helping"]);
    expect(scenario.clinical?.medications).toEqual(["Salbutamol reliever, used twice last night"]);
    expect(scenario.clinical?.allergies).toEqual(["Penicillin — rash"]);
    expect(scenario.clinical?.initialVitals).toEqual({
      systolicMmHg: 138, diastolicMmHg: 84, heartRateBpm: 112, respiratoryRateBpm: 26, temperatureC: 37.8, spo2Percent: 92,
    });
    expect(scenario.clinical?.examination).toEqual(["Fine crackles at both bases"]);
    expect(scenario.clinical?.investigations).toEqual(["ECG requested — sinus tachycardia"]);
  });

  it("omits the clinical block entirely when nothing clinical was written", () => {
    const scenario = buildNewCaseScenario(
      { ...completeAnswers, clinical: { history: ["", "  "], initialVitals: {} } },
      { randomSuffix: "abc12345" },
    );
    expect(scenario.clinical).toBeUndefined();
    expect(validateScenario(scenario)).toEqual({ ok: true });
  });

  it("turns each good-performance line into a manual rubric row with a stable id and no tags", () => {
    const scenario = buildNewCaseScenario(
      {
        ...completeAnswers,
        goodPerformance: ["Ask about inhaler use and triggers", "Request an ECG urgently", "Ask about inhaler use and triggers"],
      },
      { randomSuffix: "abc12345" },
    );
    expect(validateScenario(scenario)).toEqual({ ok: true });
    const manual = scenario.reviewRubric.filter((row) => row.rubricId.startsWith("good_performance_"));
    expect(manual).toEqual([
      { rubricId: "good_performance_ask_about_inhaler_use_and_triggers", label: "Ask about inhaler use and triggers", requiredTraceTags: [] },
      { rubricId: "good_performance_request_an_ecg_urgently", label: "Request an ECG urgently", requiredTraceTags: [] },
      { rubricId: "good_performance_ask_about_inhaler_use_and_triggers_2", label: "Ask about inhaler use and triggers", requiredTraceTags: [] },
    ]);
    // Free text never becomes a required or safety-critical tag.
    expect(scenario.requiredTraceTags).toEqual([NEW_CASE_OPENING_TRACE_TAG]);
    expect(scenario.governance.safetyCriticalTraceTags).toEqual([NEW_CASE_OPENING_TRACE_TAG]);
  });

  it("editing a reopened case writes and clears the clinical block exactly", () => {
    const loaded = loadedEdDraft();
    const edited = applyNewCaseAnswersToScenario(
      loaded,
      answersFromLoaded(loaded, { clinical: FULL_CLINICAL }),
    );
    expect(validateScenario(edited)).toEqual({ ok: true });
    expect(edited.clinical?.initialVitals?.heartRateBpm).toBe(112);

    const cleared = applyNewCaseAnswersToScenario(edited, answersFromLoaded(edited, { clinical: {} }));
    expect(cleared.clinical).toBeUndefined();
    expect(validateScenario(cleared)).toEqual({ ok: true });
  });

  it("an edit that omits clinical and good performance leaves the loaded block and rubric untouched", () => {
    const loaded = loadedEdDraft();
    const withClinical: Scenario = { ...loaded, clinical: { history: ["Wheeze overnight"] } };
    const edited = applyNewCaseAnswersToScenario(
      withClinical,
      answersFromLoaded(withClinical, { title: "Only the title changed" }),
    );
    expect(edited.clinical).toEqual({ history: ["Wheeze overnight"] });
    expect(edited.reviewRubric).toEqual(loaded.reviewRubric);
  });

  it("good-performance reconciliation keeps loaded ids and tags, edits labels, removes and appends", () => {
    const loaded = loadedEdDraft();
    const lines = [
      // Unchanged lines keep their loaded rows exactly.
      loaded.reviewRubric[0]?.label as string,
      // Edited line at the same position (was urgent_recognition): at least
      // half of its words are the same, so it keeps id + tags, new label.
      "Urgent recognition and immediate escalation",
      loaded.reviewRubric[2]?.label as string,
      loaded.reviewRubric[3]?.label as string,
      // New line mints a manual row with no tags.
      "Explain the plan to the family in plain words",
    ];
    const edited = applyNewCaseAnswersToScenario(
      loaded,
      answersFromLoaded(loaded, { goodPerformance: lines }),
    );
    expect(validateScenario(edited)).toEqual({ ok: true });
    expect(edited.reviewRubric).toEqual([
      loaded.reviewRubric[0],
      { ...loaded.reviewRubric[1], label: "Urgent recognition and immediate escalation" },
      loaded.reviewRubric[2],
      loaded.reviewRubric[3],
      {
        rubricId: "good_performance_explain_the_plan_to_the_family_in_plain_words",
        label: "Explain the plan to the family in plain words",
        requiredTraceTags: [],
      },
    ]);

    // A line the author removed removes its row; the kept row is untouched.
    const removed = applyNewCaseAnswersToScenario(
      loaded,
      answersFromLoaded(loaded, { goodPerformance: [loaded.reviewRubric[0]?.label as string] }),
    );
    expect(removed.reviewRubric).toEqual([loaded.reviewRubric[0]]);
    // Safety-critical and required tags are never touched by free text.
    expect(edited.requiredTraceTags).toEqual(loaded.requiredTraceTags);
    expect(edited.governance.safetyCriticalTraceTags).toEqual(loaded.governance.safetyCriticalTraceTags);
  });

  it("tags do not move when a deleted line's neighbour moves up and is reworded", () => {
    const loaded: Scenario = {
      ...loadedEdDraft(),
      reviewRubric: [
        { rubricId: "ecg_row", label: "Request an ECG", requiredTraceTags: ["ecg_request"] },
        { rubricId: "today_row", label: "Request an ECG today", requiredTraceTags: ["other_tag"] },
      ],
    };
    const edited = reconcileGoodPerformanceRubric(loaded.reviewRubric, ["Request an ECG tomorrow"]);
    expect(edited.map((row) => row.requiredTraceTags)).toEqual([[]]);
  });

  it("tags do not move: deleting an auto-scored line and adding a new line gives the new row no tags (U6c)", () => {
    const loaded: Scenario = {
      ...loadedEdDraft(),
      reviewRubric: [
        { rubricId: "encounter_opening", label: "Patient opening", requiredTraceTags: ["encounter_opening"] },
        { rubricId: "ecg_row", label: "Request an ECG", requiredTraceTags: ["ecg_request"] },
        { rubricId: "explain_row", label: "Explain the plan", requiredTraceTags: ["explain_plan"] },
      ],
    };
    // The author deletes "Request an ECG" and adds "Check inhaler technique".
    for (const lines of [
      ["Explain the plan", "Check inhaler technique"],
      ["Check inhaler technique", "Explain the plan"],
    ] as const) {
      const edited = applyNewCaseAnswersToScenario(
        loaded,
        answersFromLoaded(loaded, { goodPerformance: [...lines] }),
      );
      expect(validateScenario(edited)).toEqual({ ok: true });
      const byLabel = new Map(edited.reviewRubric.map((row) => [row.label, row]));
      // The unchanged line keeps its loaded row exactly, wherever it sits.
      expect(byLabel.get("Explain the plan")).toEqual({
        rubricId: "explain_row",
        label: "Explain the plan",
        requiredTraceTags: ["explain_plan"],
      });
      // The old auto-scored row is gone; it did not move onto the new line.
      expect(byLabel.has("Request an ECG")).toBe(false);
      expect(edited.reviewRubric.some((row) => row.rubricId === "ecg_row")).toBe(false);
      expect(byLabel.get("Check inhaler technique")).toEqual({
        rubricId: "good_performance_check_inhaler_technique",
        label: "Check inhaler technique",
        requiredTraceTags: [],
      });
    }
  });

  it("a same-position rewrite sharing fewer than half its words loses the loaded row and its tags (U6c)", () => {
    const loaded = loadedEdDraft();
    const lines = [
      loaded.reviewRubric[0]?.label as string,
      // Was "Urgent recognition and escalation": only "and" survives.
      "Recognise possible ACS and escalate immediately",
      loaded.reviewRubric[2]?.label as string,
      loaded.reviewRubric[3]?.label as string,
    ];
    const edited = applyNewCaseAnswersToScenario(
      loaded,
      answersFromLoaded(loaded, { goodPerformance: lines }),
    );
    expect(edited.reviewRubric.some((row) => row.rubricId === "urgent_recognition")).toBe(false);
    const rewritten = edited.reviewRubric.find((row) => row.label === lines[1]);
    expect(rewritten?.requiredTraceTags).toEqual([]);
    expect(rewritten?.rubricId.startsWith("good_performance_")).toBe(true);
  });

  // U9b item 1 — Sex offers only Female and Male; a loaded "child" token is
  // kept on an unchanged save but the page assessor says sex is still open,
  // because the factory derives no sex from it.
  it("offers only Female and Male for Sex, and a loaded child token stays open but is preserved", () => {
    expect(APPEARANCE_SEX_OPTIONS).toEqual([
      { value: "female", label: "Female" },
      { value: "male", label: "Male" },
    ]);

    const loaded = loadedEdDraft();
    const childToken: Scenario = {
      ...loaded,
      actors: loaded.actors.map((actor) =>
        actor.role === "patient" && actor.phenotype
          ? { ...actor, phenotype: { ...actor.phenotype, gender_presentation: "child" } }
          : actor,
      ),
    };
    const patient = childToken.actors.find((actor) => actor.role === "patient");
    expect(appearanceAnswersOfPhenotype(patient?.phenotype).sex).toBeUndefined();
    const assessment = assessPatientAppearance(patient?.phenotype);
    expect(assessment.accepted).toBe(false);
    expect(assessment.missingEntryItems).toContain("the patient's sex");
    expect(assessment.openAnswers).toContain("the patient's sex");
    expect(appearanceFactsOf(patient?.phenotype).find((fact) => fact.label === "Sex")?.value).toBe(
      "Not described yet",
    );

    const saved = applyNewCaseAnswersToScenario(childToken, {
      ...answersFromLoaded(childToken),
      appearance: appearanceAnswersOfPhenotype(patient?.phenotype),
    });
    const savedPatient = saved.actors.find((actor) => actor.role === "patient")
      ?.phenotype as unknown as Record<string, unknown>;
    expect(savedPatient["gender_presentation"]).toBe("child");
  });

  // U9 — "What the patient looks like".
  const appearanceAnswers = {
    sex: "female",
    build: "average",
    skinTone: "warm_medium",
    hairColor: "dark_brown",
    hairStyle: "ponytail-high",
    heightCm: 168,
    clothes: "gown",
  } as const;

  it("builds the guided appearance onto the phenotype with factory tokens, age copied once", () => {
    const scenario = buildNewCaseScenario(
      { ...completeAnswers, appearance: appearanceAnswers },
      { randomSuffix: "abc12345" },
    );
    expect(validateScenario(scenario)).toEqual({ ok: true });
    expect(scenario.actors[0]?.phenotype).toMatchObject({
      age: 62,
      gender_presentation: "adult_female",
      body_profile: "adult_standard",
      build: "average_adult",
      skin_tone: "warm_medium",
      hair_color: "dark_brown",
      hair_style: "ponytail-high",
      height_cm: 168,
      clothing_style: "clinical_exam_tshirt_chest_pain",
      garmentLayers: ["hospital_gown"],
    });
    expect(scenario.actors[0]?.phenotype?.skin_tone_selection_seed).toBeUndefined();
  });

  it("a child age gets a pediatric body profile, never an adult one", () => {
    const filled = fillAppearanceAnswersFromSeed({ age: 9, appearance: {} }, "child_case_v1");
    const scenario = buildNewCaseScenario(
      { ...completeAnswers, age: 9, appearance: filled },
      { scenarioId: "child_case_v1" },
    );
    const phenotype = scenario.actors[0]?.phenotype as unknown as Record<string, unknown>;
    expect(phenotype["body_profile"]).toBe("pediatric_school_age");
    expect(phenotype["height_cm"]).toBe(filled.heightCm);
    expect(filled.heightCm).toBeGreaterThanOrEqual(100);
    expect(filled.heightCm).toBeLessThanOrEqual(160);
    expect(phenotype["clothing_style"]).not.toBe("clinical_exam_tshirt_chest_pain");
    expect(phenotype["gender_presentation"]).not.toContain("adult");
    expect(phenotype["skin_tone"]).toBe(filled.skinTone);
    expect(validateScenario(scenario)).toEqual({ ok: true });
  });

  it("the seeded fill is deterministic, fills only empties, and never reads the patient's name", () => {
    const first = fillAppearanceAnswersFromSeed({ age: 40, appearance: { sex: "male" } }, "seed_case_v1");
    const second = fillAppearanceAnswersFromSeed({ age: 40, appearance: { sex: "male" } }, "seed_case_v1");
    expect(second).toEqual(first);
    expect(first.sex).toBe("male");
    expect(first.skinToneChosenAtRandom).toBe(true);

    const names = ["Robert Hayes", "Aisha Khan", "James Okafor", "Wei Chen"];
    // U9b item 6: the name goes INTO the choosing function (as the form
    // passes it), not only through the later save — and changes nothing.
    const fillsByName = names.map((patientName) =>
      fillAppearanceAnswersFromSeed({ age: 40, appearance: { sex: "male" }, patientName }, "seed_case_v1"),
    );
    for (const filledByName of fillsByName.slice(1)) {
      expect(filledByName).toEqual(fillsByName[0]);
    }
    expect(fillsByName[0]).toEqual(first);
    const phenotypes = names.map((patientName) => {
      const scenario = buildNewCaseScenario(
        { ...completeAnswers, patientName, age: 40, appearance: first },
        { scenarioId: "seed_case_v1" },
      );
      return scenario.actors[0]?.phenotype;
    });
    for (const phenotype of phenotypes.slice(1)) {
      expect(phenotype).toEqual(phenotypes[0]);
    }
    // The random skin tone is recorded in the existing selection fields.
    const record = phenotypes[0] as unknown as Record<string, unknown>;
    expect(record["skin_tone_selection_seed"]).toBe("seed_case_v1");
    expect(record["skin_tone_selection_note"]).toBe("chosen at random");
  });

  it("the factory entry assessment accepts a full guided appearance and names what is missing otherwise", () => {
    const full = buildNewCaseScenario(
      { ...completeAnswers, appearance: appearanceAnswers },
      { randomSuffix: "abc12345" },
    );
    expect(assessPatientAppearance(full.actors[0]?.phenotype).accepted).toBe(true);

    const ageOnly = buildNewCaseScenario(completeAnswers, { randomSuffix: "abc12345" });
    const refused = assessPatientAppearance(ageOnly.actors[0]?.phenotype);
    expect(refused.accepted).toBe(false);
    expect(refused.missingEntryItems).toEqual(["a height", "the patient's sex", "clothes"]);

    const none = assessPatientAppearance(undefined);
    expect(none.accepted).toBe(false);
    expect(none.missingEntryItems).toContain("the patient's age");
    expect(none.openAnswers).toContain("a skin tone");
  });

  it("the described check matches the factory body_param plan validation on the same phenotypes (U9b)", () => {
    // Independent plan-input derivation, following the factory's own rule
    // (phenotype_macros.py: female before male; "child" carries no sex):
    // a phenotype is factory-described only when the real body_param schema
    // accepts age, derived sex, a positive height and a garment token.
    const planInputOf = (phenotype: Record<string, unknown> | undefined) => {
      const token = typeof phenotype?.["gender_presentation"] === "string" ? phenotype["gender_presentation"].toLowerCase() : "";
      const sex = token.includes("female") ? "female" : token.includes("male") ? "male" : undefined;
      const layers = Array.isArray(phenotype?.["garmentLayers"])
        ? phenotype["garmentLayers"].filter((layer): layer is string => typeof layer === "string" && layer.length > 0)
        : [];
      const garmentLayers =
        layers[0] ??
        (typeof phenotype?.["clothing_style"] === "string" && phenotype["clothing_style"].length > 0
          ? phenotype["clothing_style"]
          : undefined);
      return {
        actorId: "actor_patient_1_v1",
        ...(typeof phenotype?.["age"] === "number" ? { ageYears: phenotype["age"] } : {}),
        ...(sex !== undefined ? { sex } : {}),
        ...(typeof phenotype?.["height_cm"] === "number" ? { heightCm: phenotype["height_cm"] } : {}),
        ...(garmentLayers !== undefined ? { garmentLayers } : {}),
      };
    };
    const factoryAccepts = (phenotype: Record<string, unknown> | undefined) => {
      const height = phenotype?.["height_cm"];
      return (
        phenotype !== undefined &&
        Object.keys(phenotype).length > 0 &&
        typeof height === "number" &&
        height > 0 &&
        factoryStationSchemas.body_param["~standard"].validate(planInputOf(phenotype)).issues === undefined
      );
    };

    const full = buildNewCaseScenario(
      { ...completeAnswers, appearance: appearanceAnswers },
      { randomSuffix: "abc12345" },
    ).actors[0]?.phenotype as unknown as Record<string, unknown>;
    const cases: Array<Record<string, unknown> | undefined> = [
      full,
      { ...full, gender_presentation: "child" },
      { ...full, gender_presentation: "adult_female_parent" },
      { ...full, height_cm: 0 },
      { ...full, height_cm: undefined },
      { age: 62 },
      { age: 62, height_cm: 170, gender_presentation: "adult_male" },
      undefined,
      {},
    ];
    for (const phenotype of cases) {
      expect(assessPatientAppearance(phenotype as never).accepted).toBe(factoryAccepts(phenotype));
    }
  });

  it("reopening with appearance answers derived from the loaded case changes nothing else", () => {
    const loaded = loadedEdDraft();
    const patient = loaded.actors.find((actor) => actor.role === "patient");
    const withAppearance: NewCaseAnswers = {
      ...answersFromLoaded(loaded, { title: "ED chest pain, retitled for teaching" }),
      appearance: appearanceAnswersOfPhenotype(patient?.phenotype),
    };
    const edited = applyNewCaseAnswersToScenario(loaded, withAppearance);
    expect(validateScenario(edited)).toEqual({ ok: true });
    expect(edited).toEqual({ ...loaded, title: "ED chest pain, retitled for teaching" });
  });

  it("reopening preserves phenotype fields the screen does not show and tokens it cannot show", () => {
    const loaded = loadedEdDraft();
    const patient = loaded.actors.find((actor) => actor.role === "patient");
    if (!patient?.phenotype) {
      throw new Error("ED patient must carry a phenotype");
    }
    const enriched: Scenario = {
      ...loaded,
      actors: loaded.actors.map((actor) =>
        actor.role === "patient"
          ? {
              ...actor,
              phenotype: {
                ...actor.phenotype,
                build: "bariatric",
                hair_density: 0.5,
                reference_portrait: { path: "p.png", sha256: "abc", licence: "CC0" },
              },
            }
          : actor,
      ),
    };
    const enrichedPatient = enriched.actors.find((actor) => actor.role === "patient");
    const edited = applyNewCaseAnswersToScenario(enriched, {
      ...answersFromLoaded(enriched),
      appearance: appearanceAnswersOfPhenotype(enrichedPatient?.phenotype),
    });
    expect(edited.actors.find((actor) => actor.role === "patient")?.phenotype).toEqual(enrichedPatient?.phenotype);
    expect(validateScenario(edited)).toEqual({ ok: true });
  });

  it("clearing a shown answer clears only that field; changing the age band re-derives the body profile", () => {
    const loaded = loadedEdDraft();
    const patient = loaded.actors.find((actor) => actor.role === "patient");
    const cleared = applyNewCaseAnswersToScenario(loaded, {
      ...answersFromLoaded(loaded),
      appearance: { ...appearanceAnswersOfPhenotype(patient?.phenotype), skinTone: undefined },
    });
    const clearedPatient = cleared.actors.find((actor) => actor.role === "patient");
    expect(clearedPatient?.phenotype?.skin_tone).toBeUndefined();
    expect(clearedPatient?.phenotype?.height_cm).toBe(patient?.phenotype?.height_cm);

    const childAge = applyNewCaseAnswersToScenario(loaded, {
      ...answersFromLoaded(loaded, { age: 10 }),
      appearance: appearanceAnswersOfPhenotype(patient?.phenotype),
    });
    const childPatient = childAge.actors.find((actor) => actor.role === "patient")?.phenotype as unknown as Record<
      string,
      unknown
    >;
    expect(childPatient["body_profile"]).toBe("pediatric_school_age");
    expect(childPatient["age"]).toBe(10);
  });

  // U9b item 2 — the age alone decides child or adult. Crossing the border
  // (in either direction, or adding an age) re-derives sex/build/body-profile
  // tokens from the plain answers that still make sense, and clears the
  // answers that no longer fit (clothes, height, skin tone, hair style).
  const adultAppearance = {
    sex: "female",
    build: "average",
    skinTone: "warm_medium",
    hairColor: "dark_brown",
    hairStyle: "ponytail-high",
    heightCm: 168,
    clothes: "gown",
  } as const;
  const childAppearance = {
    sex: "female",
    build: "average",
    skinTone: "warm_light_child",
    hairColor: "dark_brown",
    hairStyle: "straight-shoulder-centre-part",
    heightCm: 125,
    clothes: "exam_tshirt",
  } as const;

  it("reconciles every appearance field across the age border, both ways and from empty (U9b)", () => {
    const toChild = reconcileAppearanceForAgeChange(62, 8, { ...adultAppearance });
    expect(toChild.bandChanged).toBe(true);
    expect(toChild.clearedFields).toEqual(["hairStyle", "heightCm", "clothes"]);
    expect(toChild.appearance).toEqual({
      sex: "female",
      skinTone: "warm_medium",
      build: "average",
      hairColor: "dark_brown",
    });

    const toAdult = reconcileAppearanceForAgeChange(8, 62, { ...childAppearance });
    expect(toAdult.bandChanged).toBe(true);
    expect(toAdult.clearedFields).toEqual(["skinTone", "heightCm", "clothes"]);
    expect(toAdult.appearance).toEqual({
      sex: "female",
      build: "average",
      hairColor: "dark_brown",
      hairStyle: "straight-shoulder-centre-part",
    });

    const fromEmpty = reconcileAppearanceForAgeChange(undefined, 8, { ...adultAppearance });
    expect(fromEmpty.bandChanged).toBe(true);
    expect(fromEmpty.clearedFields).toEqual(["hairStyle", "heightCm", "clothes"]);
    expect(fromEmpty.appearance).toEqual(toChild.appearance);

    const sameBand = reconcileAppearanceForAgeChange(62, 70, { ...adultAppearance });
    expect(sameBand.bandChanged).toBe(false);
    expect(sameBand.clearedFields).toEqual([]);
    expect(sameBand.appearance).toEqual({ ...adultAppearance });
  });

  it("a child age never stores the adult gown bundle, adult height, or adult tokens (U9b)", () => {
    const scenario = buildNewCaseScenario(
      { ...completeAnswers, age: 8, appearance: { ...adultAppearance } },
      { randomSuffix: "abc12345" },
    );
    const phenotype = scenario.actors[0]?.phenotype as unknown as Record<string, unknown>;
    expect(phenotype["gender_presentation"]).toBe("child_female");
    expect(phenotype["build"]).toBe("average_child");
    expect(phenotype["body_profile"]).toBe("pediatric_school_age");
    expect(phenotype["clothing_style"]).toBeUndefined();
    expect(phenotype["garmentLayers"]).toBeUndefined();
    expect(phenotype["height_cm"]).toBeUndefined();
    expect(phenotype["skin_tone"]).toBe("warm_medium");
    expect(phenotype["hair_style"]).toBeUndefined();
    expect(phenotype["hair_color"]).toBe("dark_brown");
    expect(validateScenario(scenario)).toEqual({ ok: true });
  });

  it("a 62-year-old never stores the pediatric profile, 125 cm, or a child clothes bundle (U9b)", () => {
    const scenario = buildNewCaseScenario(
      { ...completeAnswers, age: 62, appearance: { ...childAppearance } },
      { randomSuffix: "abc12345" },
    );
    const phenotype = scenario.actors[0]?.phenotype as unknown as Record<string, unknown>;
    expect(phenotype["gender_presentation"]).toBe("adult_female");
    expect(phenotype["build"]).toBe("average_adult");
    expect(phenotype["body_profile"]).toBe("adult_standard");
    expect(phenotype["clothing_style"]).toBeUndefined();
    expect(phenotype["garmentLayers"]).toBeUndefined();
    expect(phenotype["height_cm"]).toBeUndefined();
    expect(phenotype["skin_tone"]).toBeUndefined();
    expect(phenotype["hair_style"]).toBe("straight-shoulder-centre-part");
  });

  it("editing a loaded adult case down to a child age re-derives tokens and clears the rest (U9b)", () => {
    const loaded = loadedEdDraft();
    const patient = loaded.actors.find((actor) => actor.role === "patient");
    const edited = applyNewCaseAnswersToScenario(loaded, {
      ...answersFromLoaded(loaded, { age: 10 }),
      appearance: appearanceAnswersOfPhenotype(patient?.phenotype),
    });
    const phenotype = edited.actors.find((actor) => actor.role === "patient")?.phenotype as unknown as Record<
      string,
      unknown
    >;
    expect(phenotype["age"]).toBe(10);
    expect(phenotype["gender_presentation"]).toBe("child_male");
    expect(phenotype["build"]).toBe("average_child");
    expect(phenotype["body_profile"]).toBe("pediatric_school_age");
    expect(phenotype["height_cm"]).toBeUndefined();
    expect(phenotype["clothing_style"]).toBeUndefined();
    expect(phenotype["garmentLayers"]).toBeUndefined();
    expect(phenotype["skin_tone"]).toBe("warm_medium");
  });

  it("editing a loaded case with no age to age 8 fits every field to a child (U9b)", () => {
    const loaded = loadedEdDraft();
    const noAge: Scenario = {
      ...loaded,
      actors: loaded.actors.map((actor) => {
        if (actor.role !== "patient" || !actor.phenotype) {
          return actor;
        }
        const { age: _droppedAge, ...withoutAge } = actor.phenotype;
        void _droppedAge;
        return { ...actor, phenotype: withoutAge };
      }),
    };
    const patient = noAge.actors.find((actor) => actor.role === "patient");
    const edited = applyNewCaseAnswersToScenario(noAge, {
      ...answersFromLoaded(noAge, { age: 8 }),
      appearance: appearanceAnswersOfPhenotype(patient?.phenotype),
    });
    const phenotype = edited.actors.find((actor) => actor.role === "patient")?.phenotype as unknown as Record<
      string,
      unknown
    >;
    expect(phenotype["gender_presentation"]).toBe("child_male");
    expect(phenotype["build"]).toBe("average_child");
    expect(phenotype["body_profile"]).toBe("pediatric_school_age");
    expect(phenotype["height_cm"]).toBeUndefined();
    expect(phenotype["clothing_style"]).toBeUndefined();
    expect(phenotype["skin_tone"]).toBe("warm_medium");
  });

  it("editing a loaded child case up to 62 re-derives tokens and clears child-only answers (U9b)", () => {
    const child = buildNewCaseScenario(
      { ...completeAnswers, age: 8, appearance: { ...childAppearance } },
      { scenarioId: "child_case_62_v1" },
    );
    const patient = child.actors[0];
    const edited = applyNewCaseAnswersToScenario(child, {
      ...completeAnswers,
      age: 62,
      appearance: appearanceAnswersOfPhenotype(patient?.phenotype),
    });
    const phenotype = edited.actors.find((actor) => actor.role === "patient")?.phenotype as unknown as Record<
      string,
      unknown
    >;
    expect(phenotype["gender_presentation"]).toBe("adult_female");
    expect(phenotype["build"]).toBe("average_adult");
    expect(phenotype["body_profile"]).toBe("adult_standard");
    expect(phenotype["height_cm"]).toBeUndefined();
    expect(phenotype["clothing_style"]).toBeUndefined();
    expect(phenotype["skin_tone"]).toBeUndefined();
    expect(phenotype["hair_style"]).toBe("straight-shoulder-centre-part");
  });

  // U9b item 3 — clearing a random skin tone removes its seed and note.
  it("clearing a random skin tone removes the selection seed and note (U9b)", () => {
    const loaded = loadedEdDraft();
    const withRandomSkin: Scenario = {
      ...loaded,
      actors: loaded.actors.map((actor) =>
        actor.role === "patient" && actor.phenotype
          ? {
              ...actor,
              phenotype: {
                ...actor.phenotype,
                skin_tone: "warm_medium",
                skin_tone_selection_seed: loaded.scenarioId,
                skin_tone_selection_note: "chosen at random",
              },
            }
          : actor,
      ),
    };
    const patient = withRandomSkin.actors.find((actor) => actor.role === "patient");
    const derived = appearanceAnswersOfPhenotype(patient?.phenotype);
    expect(derived.skinToneChosenAtRandom).toBe(true);

    const cleared = applyNewCaseAnswersToScenario(withRandomSkin, {
      ...answersFromLoaded(withRandomSkin),
      appearance: { ...derived, skinTone: undefined, skinToneChosenAtRandom: false },
    });
    const clearedRecord = cleared.actors.find((actor) => actor.role === "patient")?.phenotype as unknown as Record<
      string,
      unknown
    >;
    expect(clearedRecord["skin_tone"]).toBeUndefined();
    expect(clearedRecord["skin_tone_selection_seed"]).toBeUndefined();
    expect(clearedRecord["skin_tone_selection_note"]).toBeUndefined();

    // A new case built with a cleared tone writes no seed either.
    const built = buildNewCaseScenario(
      {
        ...completeAnswers,
        appearance: { ...appearanceAnswers, skinTone: undefined, skinToneChosenAtRandom: true },
      },
      { randomSuffix: "abc12345" },
    );
    const builtRecord = built.actors[0]?.phenotype as unknown as Record<string, unknown>;
    expect(builtRecord["skin_tone"]).toBeUndefined();
    expect(builtRecord["skin_tone_selection_seed"]).toBeUndefined();
    expect(builtRecord["skin_tone_selection_note"]).toBeUndefined();
  });

  // U9b item 4 — an age with no appearance answer writes NO body_profile;
  // such a case keeps its pre-U9 identity (the age alone).
  it("age without any appearance answer writes no body_profile (U9b)", () => {
    const adult = buildNewCaseScenario({ ...completeAnswers, age: 62 }, { randomSuffix: "abc12345" });
    expect(adult.actors[0]?.phenotype).toEqual({ age: 62 });

    const child = buildNewCaseScenario({ ...completeAnswers, age: 8 }, { randomSuffix: "abc12345" });
    expect(child.actors[0]?.phenotype).toEqual({ age: 8 });

    // With an appearance answer, the derived profile is written as before.
    const withSkin = buildNewCaseScenario(
      { ...completeAnswers, age: 8, appearance: { skinTone: "warm_light" } },
      { randomSuffix: "abc12345" },
    );
    const withSkinRecord = withSkin.actors[0]?.phenotype as unknown as Record<string, unknown>;
    expect(withSkinRecord["body_profile"]).toBe("pediatric_school_age");
    expect(withSkinRecord["skin_tone"]).toBe("warm_light");

    // Edit path: a loaded age-only case gains no profile when only the age moves.
    const edited = applyNewCaseAnswersToScenario(adult, {
      ...completeAnswers,
      age: 63,
      appearance: {},
    });
    expect(edited.actors[0]?.phenotype).toEqual({ age: 63 });
  });

  // U9b item 5 — the seeded choice varies across cases: over 200 ids every
  // allowed value appears for each field, and heights vary in a plausible
  // range per sex (not one or two fixed values).
  it("seeded fill over 200 ids hits every allowed value, with varying plausible heights (U9b)", () => {
    const ids = Array.from({ length: 200 }, (_, index) => `u9b_seed_${index}_v1`);
    const countsOf = (values: Array<string | undefined>) => {
      const counts = new Map<string, number>();
      for (const value of values) {
        if (value !== undefined) {
          counts.set(value, (counts.get(value) ?? 0) + 1);
        }
      }
      return counts;
    };

    const adult = ids.map((id) => fillAppearanceAnswersFromSeed({ age: 40, appearance: {} }, id));
    expect(countsOf(adult.map((a) => a.sex)).size).toBe(2);
    for (const build of ["slim", "average", "athletic", "heavy"]) {
      expect(countsOf(adult.map((a) => a.build)).get(build)).toBeGreaterThan(0);
    }
    for (const tone of ["warm_light", "warm_medium", "medium_warm", "deep_warm"]) {
      expect(countsOf(adult.map((a) => a.skinTone)).get(tone)).toBeGreaterThan(0);
    }
    expect(countsOf(adult.map((a) => a.skinTone)).get("warm_light_child")).toBeUndefined();
    for (const color of ["black", "dark_brown", "brown", "light_brown"]) {
      expect(countsOf(adult.map((a) => a.hairColor)).get(color)).toBeGreaterThan(0);
    }
    // G1: seeded styles are the station menu ids for each person's group.
    for (const style of [
      "straight-shoulder-side-part",
      "straight-shoulder-centre-part",
      "straight-long-side-part",
      "straight-long-centre-part",
      "short-tapered-crop",
      "short-side-swept",
      "short-tight-coils",
      "ponytail-high",
      "ponytail-mid",
      "ponytail-low",
      "bun-high",
      "bun-mid",
      "bun-low",
    ]) {
      expect(countsOf(adult.map((a) => a.hairStyle)).get(style)).toBeGreaterThan(0);
    }
    expect(countsOf(adult.map((a) => a.clothes)).get("gown")).toBeGreaterThan(0);
    expect(countsOf(adult.map((a) => a.clothes)).get("casual")).toBeGreaterThan(0);
    expect(countsOf(adult.map((a) => a.clothes)).get("exam_tshirt")).toBeUndefined();

    const femaleHeights = adult.filter((a) => a.sex === "female").map((a) => a.heightCm as number);
    const maleHeights = adult.filter((a) => a.sex === "male").map((a) => a.heightCm as number);
    expect(new Set(femaleHeights).size).toBeGreaterThanOrEqual(10);
    expect(Math.min(...femaleHeights)).toBeGreaterThanOrEqual(152);
    expect(Math.max(...femaleHeights)).toBeLessThanOrEqual(179);
    expect(new Set(maleHeights).size).toBeGreaterThanOrEqual(10);
    expect(Math.min(...maleHeights)).toBeGreaterThanOrEqual(164);
    expect(Math.max(...maleHeights)).toBeLessThanOrEqual(192);

    const child = ids.map((id) => fillAppearanceAnswersFromSeed({ age: 8, appearance: {} }, id));
    expect(countsOf(child.map((a) => a.sex)).size).toBe(2);
    for (const build of ["slim", "average", "athletic", "heavy"]) {
      expect(countsOf(child.map((a) => a.build)).get(build)).toBeGreaterThan(0);
    }
    for (const tone of ["warm_light_child", "warm_light", "warm_medium", "medium_warm", "deep_warm"]) {
      expect(countsOf(child.map((a) => a.skinTone)).get(tone)).toBeGreaterThan(0);
    }
    for (const color of ["black", "dark_brown", "brown", "light_brown"]) {
      expect(countsOf(child.map((a) => a.hairColor)).get(color)).toBeGreaterThan(0);
    }
    // G1: child girls draw from the girl menu; the withheld high ponytail
    // and grey-family colours never appear for children.
    const childFemaleStyles = countsOf(child.filter((a) => a.sex === "female").map((a) => a.hairStyle));
    expect(childFemaleStyles.get("straight-long-centre-part")).toBeGreaterThan(0);
    expect(childFemaleStyles.get("ponytail-high")).toBeUndefined();
    expect(countsOf(child.map((a) => a.hairColor)).get("grey")).toBeUndefined();
    expect(countsOf(child.map((a) => a.hairColor)).get("white")).toBeUndefined();
    expect(countsOf(child.map((a) => a.clothes)).get("exam_tshirt")).toBeGreaterThan(0);
    expect(countsOf(child.map((a) => a.clothes)).get("casual")).toBeGreaterThan(0);
    expect(countsOf(child.map((a) => a.clothes)).get("gown")).toBeUndefined();

    const childHeights = child.map((a) => a.heightCm as number);
    expect(new Set(childHeights).size).toBeGreaterThanOrEqual(10);
    expect(Math.min(...childHeights)).toBeGreaterThanOrEqual(100);
    expect(Math.max(...childHeights)).toBeLessThanOrEqual(150);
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
