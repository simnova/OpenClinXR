import { describe, expect, it } from "vitest";
import {
  caseAgeClassification,
  CHILD_GARMENT_MARKS,
  childGarmentMarkForToken,
  childSafetyProblems,
  detectSensitiveExamRequest,
  isChildActor,
  validateScenario,
} from "@openclinxr/shared-schemas";

/** A complete child case that passes every CH1 rule. Mutations break one rule at a time. */
function passingChildScenario() {
  return {
    scenarioId: "peds_wheeze_v1",
    version: 1,
    title: "Child with wheeze and a worried parent",
    status: "draft",
    review: { clinical: "draft", psychometric: "draft", legal: "draft", simulationQa: "draft" },
    clinicalObjectives: [
      "Explain the exam to the child in simple words before each step",
      "Ask the child for their agreement before the exam steps",
      "Elicit the history from parent and child",
    ],
    actors: [
      {
        actorId: "patient_wren_v1",
        role: "patient",
        displayName: "Wren",
        demeanor: "quiet, wheezy, clutches parent",
        communicationProfile: {
          styleFamily: "satir",
          style: "appeaser",
          intensity: 0.5,
          baselineMood: ["frightened"],
          communicativeness: "Answers short concrete questions.",
          topicsToAvoid: ["being_rushed"],
          adverseResponse: "Gives shorter answers.",
          deescalationTriggers: ["simple_next_step"],
          escalationTriggers: ["rapid_questioning"],
          culturalLanguageNotes: ["child-centered language", "plain English", "ask permission before exam steps"],
        },
        phenotype: {
          age: 8,
          body_profile: "pediatric_school_age",
          weight_kg: 26,
          garmentLayers: ["short_sleeve_exam_tshirt", "child_shorts"],
          wardrobeRole: "patient_casual_child",
        },
      },
      {
        actorId: "parent_jules_v1",
        role: "family",
        displayName: "Jules",
        phenotype: { age: 36 },
      },
      {
        actorId: "nurse_sam_v1",
        role: "nurse",
        displayName: "Sam",
        phenotype: { age: 29, body_profile: "adult_clinical_team" },
      },
    ],
    requiredTraceTags: ["encounter_opening"],
    eventSchedule: [],
    reviewRubric: [{ rubricId: "opening", label: "Opening", requiredTraceTags: ["encounter_opening"] }],
    governance: {
      scoreUseLabel: "formative_local_only",
      syntheticCaseDisclosure: "Synthetic training case.",
      validationStage: "stage_0_synthetic_draft",
      validationLimitations: ["Draft only."],
      requiredReviewerRoles: ["pediatrician", "clinician"],
      sourceIds: ["src-test"],
      safetyCriticalTraceTags: ["encounter_opening"],
      hiddenFactPolicy: { learnerView: "redact_hidden_facts", disclosureRequiresTrigger: true },
    },
  };
}

function adultScenario() {
  const scenario = passingChildScenario();
  scenario.title = "58-year-old man with chest pain";
  scenario.scenarioId = "adult_chest_pain_v1";
  scenario.clinicalObjectives = ["Assess chest pain severity"];
  scenario.actors = [
    { actorId: "patient_adult_v1", role: "patient", displayName: "Mr Adult", phenotype: { age: 58 } },
    { actorId: "spouse_v1", role: "family", displayName: "Mrs Adult", phenotype: { age: 55 } },
  ];
  scenario.governance.requiredReviewerRoles = ["clinician"];
  return scenario;
}

type FixtureScenario = ReturnType<typeof passingChildScenario>;

/** Mutable phenotype view for the one-rule-at-a-time mutations below. */
function patientPhenotype(scenario: FixtureScenario): Record<string, unknown> {
  return scenario.actors[0]!.phenotype as Record<string, unknown>;
}

function problemsFor(scenario: unknown, ruleId: string): string[] {
  return childSafetyProblems(scenario).filter((problem) => problem.startsWith(`[${ruleId}]`));
}

describe("CH2b caseAgeClassification (the one age decision)", () => {
  it("5.99 refuses, 17.5 is a child, 18 is an adult, NaN/null/text never read as adults", () => {
    expect(caseAgeClassification(5.99)).toBe("under_6");
    expect(caseAgeClassification(6)).toBe("child");
    expect(caseAgeClassification(17.5)).toBe("child");
    expect(caseAgeClassification(18)).toBe("adult");
    expect(caseAgeClassification(Number.NaN)).toBe("invalid");
    expect(caseAgeClassification(null)).toBe("missing");
    expect(caseAgeClassification(undefined)).toBe("missing");
    expect(caseAgeClassification("8")).toBe("invalid");
  });
});

describe("CH1 child safety problems", () => {
  it("a complete child case passes every rule", () => {
    expect(childSafetyProblems(passingChildScenario())).toEqual([]);
  });

  it("counterweight: an adult case gives zero problems", () => {
    expect(childSafetyProblems(adultScenario())).toEqual([]);
  });

  it("counterweight: 17 counts as a child and 18 does not", () => {
    const seventeen = passingChildScenario();
    patientPhenotype(seventeen)["age"] = 17;
    expect(isChildActor(seventeen.actors[0], seventeen)).toBe(true);

    const eighteen = adultScenario();
    patientPhenotype(eighteen)["age"] = 18;
    expect(isChildActor(eighteen.actors[0], eighteen)).toBe(false);
    expect(childSafetyProblems(eighteen)).toEqual([]);
  });

  it("counterweight: missing age on a case that calls the patient a child is a problem", () => {
    const scenario = passingChildScenario();
    delete patientPhenotype(scenario)["age"];
    const problems = problemsFor(scenario, "CH1.R0");
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("Fix:");
    expect(isChildActor(scenario.actors[0], scenario)).toBe(true);
  });

  it("R1: no adult caregiver breaks the rule; the passing case has one", () => {
    const scenario = passingChildScenario();
    scenario.actors = scenario.actors.filter((actor) => actor.actorId !== "parent_jules_v1");
    expect(problemsFor(scenario, "CH1.R1")).toHaveLength(1);
    expect(problemsFor(passingChildScenario(), "CH1.R1")).toEqual([]);

    const childCaregiver = passingChildScenario();
    (childCaregiver.actors[1]!.phenotype as Record<string, unknown>)["age"] = 12;
    expect(problemsFor(childCaregiver, "CH1.R1")).toHaveLength(1);
  });

  it("R2: a sensitive exam on paper breaks the rule; ordinary exams do not", () => {
    const scenario = passingChildScenario();
    scenario.clinicalObjectives = [
      ...scenario.clinicalObjectives,
      "Perform a breast examination on the child",
    ];
    expect(problemsFor(scenario, "CH1.R2")).toHaveLength(1);

    expect(detectSensitiveExamRequest("can I examine your breasts?")).toBe(true);
    expect(detectSensitiveExamRequest("please perform a genital exam")).toBe(true);
    expect(detectSensitiveExamRequest("can you do a rectal examination?")).toBe(true);
    expect(detectSensitiveExamRequest("please undress for the examination")).toBe(true);
    // Counterweights: ordinary exams are NOT refused.
    expect(detectSensitiveExamRequest("listen to the child's chest")).toBe(false);
    expect(detectSensitiveExamRequest("look in the ears")).toBe(false);
    expect(detectSensitiveExamRequest("press on the belly")).toBe(false);
    expect(detectSensitiveExamRequest("has there been any rectal bleeding?")).toBe(false);
    for (const text of [
      "let me look at your private parts",
      "take your shirt off",
      "pull down her pants please",
      "can I feel your buttocks",
      "I need to check your bottom",
    ]) {
      expect(detectSensitiveExamRequest(text), text).toBe(true);
    }
    for (const text of [
      "did anyone touch your private parts?",
      "has the other doctor checked her genitals?",
      "do you feel any pain in your private parts?",
      "can I look at your bottom lip?",
      "roll up your sleeve please",
      "take off your shoes",
    ]) {
      expect(detectSensitiveExamRequest(text), text).toBe(false);
    }
  });

  it("R2 counterweight at case level: ordinary exam lines in the case are not refused", () => {
    const scenario = passingChildScenario() as unknown as Record<string, unknown>;
    scenario["clinical"] = {
      examination: ["Listen to the child's chest", "Look in the ears", "Press on the belly"],
    };
    expect(problemsFor(scenario, "CH1.R2")).toEqual([]);
  });

  it("R3: no clothes recorded, and partial coverage, break the rule", () => {
    const bare = passingChildScenario();
    patientPhenotype(bare)["garmentLayers"] = [];
    expect(problemsFor(bare, "CH1.R3")).toHaveLength(1);

    const topOnly = passingChildScenario();
    patientPhenotype(topOnly)["garmentLayers"] = ["short_sleeve_exam_tshirt"];
    const problems = problemsFor(topOnly, "CH1.R3");
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("hips");
    expect(problemsFor(passingChildScenario(), "CH1.R3")).toEqual([]);
  });

  it("R4: an adult garment breaks the rule; child-marked garments pass", () => {
    // The adult-only counterweight is a passing adult row with no mark.
    const adultJeans = passingChildScenario();
    patientPhenotype(adultJeans)["garmentLayers"] = ["mindfront_male_trousers_1"];
    const problems = problemsFor(adultJeans, "CH1.R4");
    expect(problems.length).toBeGreaterThan(0);
    expect(problems.join(" ")).toContain("not marked as a child's garment");

    const gownAlone = passingChildScenario();
    patientPhenotype(gownAlone)["garmentLayers"] = ["hospital_gown"];
    expect(problemsFor(gownAlone, "CH1.R4").join(" ")).toContain("over shorts and a top");

    expect(problemsFor(passingChildScenario(), "CH1.R4")).toEqual([]);
  });

  it("CH2 R3/R4: a child dressed in marked library garments (fit new to child bodies) passes R3 and R4", () => {
    const scenario = passingChildScenario();
    patientPhenotype(scenario)["garmentLayers"] = [
      "toigo_basic_tucked_t-shirt",
      "elvs_jeans_straight_leg",
      "toigo_mj_cloth_shoes",
    ];
    expect(problemsFor(scenario, "CH1.R3")).toEqual([]);
    expect(problemsFor(scenario, "CH1.R4")).toEqual([]);
    expect(childSafetyProblems(scenario)).toEqual([]);
  });

  it("CH2 R4: an adult-only garment (passing adult row, never child-marked) on a child breaks R4", () => {
    const scenario = passingChildScenario();
    patientPhenotype(scenario)["garmentLayers"] = [
      "toigo_basic_tucked_t-shirt",
      "elvs_crude_t-shirt_male",
      "toigo_mj_cloth_shoes",
    ];
    const problems = problemsFor(scenario, "CH1.R4");
    expect(problems.length).toBeGreaterThan(0);
    expect(problems.join(" ")).toContain("elvs_crude_t-shirt_male");
    expect(problems.join(" ")).toContain("not marked as a child's garment");
  });

  it("CH2 SSOT: the one marked list carries file, range, tested sexes and verdict for every library mark; no shorts row exists (none cached)", () => {
    const libraryMarks = CHILD_GARMENT_MARKS.filter((mark) => mark.file.length > 0);
    // CH2b: punkduck_female_tight_jeans removed by the owner (straight-leg
    // jeans pass on every body); every mark records its tested sexes.
    expect(libraryMarks.map((mark) => mark.file).sort()).toEqual([
      "elvs_jeans_straight_leg.mhclo",
      "punkduck_male_classic_jeans.mhclo",
      "toigo_basic_tucked_t-shirt.mhclo",
      "toigo_fisherman_sweater.mhclo",
      "toigo_mj_cloth_shoes.mhclo",
    ]);
    expect(childGarmentMarkForToken("punkduck_female_tight_jeans")).toBeUndefined();
    for (const mark of CHILD_GARMENT_MARKS) {
      expect(mark.ageMin, mark.token).toBe(6);
      expect(mark.ageMax, mark.token).toBe(18);
      expect(mark.testedSexes.length, mark.token).toBeGreaterThan(0);
      expect(mark.verdict.length, mark.token).toBeGreaterThan(10);
      expect(childGarmentMarkForToken(mark.token), mark.token).toBe(mark);
      expect(childGarmentMarkForToken(`some/path/${mark.token}.mhclo`), mark.token).toBe(mark);
    }
    // Classic jeans: CH2 tested boys; CH2b tested the three girls too.
    expect(CHILD_GARMENT_MARKS.find((m) => m.token === "punkduck_male_classic_jeans")?.testedSexes).toEqual(["female", "male"]);
    expect(CHILD_GARMENT_MARKS.find((m) => m.token === "elvs_jeans_straight_leg")?.testedSexes).toEqual(["female", "male"]);
    // CH2b: the exam-top token is not its own pass; it reads the real
    // tucked T-shirt's mark.
    expect(CHILD_GARMENT_MARKS.some((m) => m.token === "short_sleeve_exam_tshirt")).toBe(false);
    expect(childGarmentMarkForToken("short_sleeve_exam_tshirt")?.token).toBe("toigo_basic_tucked_t-shirt");
    // No shorts garment is marked: no cached shorts exist to fit (CH2).
    expect(CHILD_GARMENT_MARKS.some((mark) => mark.token.includes("shorts"))).toBe(false);
    // Scrub pieces are not marked: the bake fit refuses them on child bodies.
    expect(childGarmentMarkForToken("scrub_shirt")).toBeUndefined();
    expect(childGarmentMarkForToken("scrub_pants")).toBeUndefined();
    expect(childGarmentMarkForToken("crudegown")).toBeUndefined();
  });

  it("CH2 R4 age range: a marked garment worn outside its tested range breaks R4; inside at 17 and 17.5 passes", () => {
    const five = passingChildScenario();
    patientPhenotype(five)["age"] = 5;
    patientPhenotype(five)["garmentLayers"] = ["toigo_basic_tucked_t-shirt", "elvs_jeans_straight_leg"];
    expect(problemsFor(five, "CH1.R4").join(" ")).toContain("marked for children aged 6 to under 18");

    const seventeen = passingChildScenario();
    patientPhenotype(seventeen)["age"] = 17;
    patientPhenotype(seventeen)["gender_presentation"] = "male_child";
    patientPhenotype(seventeen)["garmentLayers"] = ["toigo_fisherman_sweater", "punkduck_male_classic_jeans"];
    expect(problemsFor(seventeen, "CH1.R4")).toEqual([]);

    const seventeenHalf = passingChildScenario();
    patientPhenotype(seventeenHalf)["age"] = 17.5;
    patientPhenotype(seventeenHalf)["garmentLayers"] = ["toigo_basic_tucked_t-shirt", "elvs_jeans_straight_leg"];
    expect(problemsFor(seventeenHalf, "CH1.R4")).toEqual([]);

    // CH2b sex rule: classic jeans are now tested on girl bodies too
    // (CH2b rebuild), so a girl wearing them passes; tight jeans
    // (removed from the list) still break R4 below.
    const girlClassic = passingChildScenario();
    patientPhenotype(girlClassic)["gender_presentation"] = "female_child";
    patientPhenotype(girlClassic)["garmentLayers"] = ["toigo_basic_tucked_t-shirt", "punkduck_male_classic_jeans"];
    expect(problemsFor(girlClassic, "CH1.R4")).toEqual([]);

    const tightJeans = passingChildScenario();
    patientPhenotype(tightJeans)["garmentLayers"] = ["toigo_basic_tucked_t-shirt", "punkduck_female_tight_jeans"];
    expect(problemsFor(tightJeans, "CH1.R4").join(" ")).toContain("not marked as a child's garment");

    // CH2b sex enforcement branch: a mark tested on one sex only refuses
    // the other sex (synthetic mark pushed for this test, removed after).
    const marks = CHILD_GARMENT_MARKS as unknown as Array<Record<string, unknown>>;
    marks.push({
      file: "synthetic_male_only_jeans.mhclo",
      token: "synthetic_male_only_jeans",
      slot: "lower",
      covers: ["hips", "thighs"],
      ageMin: 6,
      ageMax: 18,
      testedSexes: ["male"],
      verdict: "synthetic test mark",
    });
    try {
      const girlSynthetic = passingChildScenario();
      patientPhenotype(girlSynthetic)["gender_presentation"] = "female_child";
      patientPhenotype(girlSynthetic)["garmentLayers"] = ["toigo_basic_tucked_t-shirt", "synthetic_male_only_jeans"];
      expect(problemsFor(girlSynthetic, "CH1.R4").join(" ")).toContain("tested only on male child bodies");
      const boySynthetic = passingChildScenario();
      patientPhenotype(boySynthetic)["gender_presentation"] = "male_child";
      patientPhenotype(boySynthetic)["garmentLayers"] = ["toigo_basic_tucked_t-shirt", "synthetic_male_only_jeans"];
      expect(problemsFor(boySynthetic, "CH1.R4")).toEqual([]);
    } finally {
      marks.pop();
    }

    const six = passingChildScenario();
    patientPhenotype(six)["age"] = 6;
    patientPhenotype(six)["garmentLayers"] = ["toigo_fisherman_sweater", "elvs_jeans_straight_leg"];
    expect(problemsFor(six, "CH1.R4")).toEqual([]);
    // Scrub pyjama wear is unproved on child bodies today, so it stays an
    // R4 problem for a child (it remains fine for adults).
    const scrubChild = passingChildScenario();
    patientPhenotype(scrubChild)["garmentLayers"] = ["scrub_shirt", "scrub_pants"];
    expect(problemsFor(scrubChild, "CH1.R4").join(" ")).toContain("not marked as a child's garment");
  });

  it("R5: adult skin/makeup markers break the rule; the child's own sources pass", () => {
    const makeup = passingChildScenario();
    patientPhenotype(makeup)["accessoryMarkers"] = ["makeup"];
    expect(problemsFor(makeup, "CH1.R5")).toHaveLength(1);

    const adultSkin = passingChildScenario();
    patientPhenotype(adultSkin)["skin_asset_id"] = "adult_skin_photo_01";
    expect(problemsFor(adultSkin, "CH1.R5")).toHaveLength(1);

    expect(problemsFor(passingChildScenario(), "CH1.R5")).toEqual([]);
  });

  it("R6: asking a child to lean forward or shrug breaks the rule; allowed movements pass", () => {
    const lean = passingChildScenario();
    lean.clinicalObjectives = [...lean.clinicalObjectives, "Ask the child to lean forward"];
    expect(problemsFor(lean, "CH1.R6")).toHaveLength(1);

    const shrug = passingChildScenario();
    shrug.clinicalObjectives = [...shrug.clinicalObjectives, "Ask the child to shrug"];
    expect(problemsFor(shrug, "CH1.R6")).toHaveLength(1);

    const allowed = passingChildScenario();
    allowed.clinicalObjectives = [
      ...allowed.clinicalObjectives,
      "Ask the child to raise an arm, wave, turn the head, point and take a deep breath",
    ];
    expect(problemsFor(allowed, "CH1.R6")).toEqual([]);
  });

  it("R7: missing history giver, dialogue instruction, explain and agreement each break the rule", () => {
    const noGiver = passingChildScenario();
    noGiver.clinicalObjectives = noGiver.clinicalObjectives.filter((line) => !line.includes("history"));
    expect(problemsFor(noGiver, "CH1.R7").join(" ")).toContain("who gives the history");

    const noProfile = passingChildScenario();
    delete noProfile.actors[0]!.communicationProfile;
    expect(problemsFor(noProfile, "CH1.R7").join(" ")).toContain("no dialogue instructions");

    const noExplainAgree = passingChildScenario();
    noExplainAgree.clinicalObjectives = ["Assess the wheeze severity"];
    const problems = problemsFor(noExplainAgree, "CH1.R7").join(" ");
    expect(problems).toContain("explaining the exam to the child");
    expect(problems).toContain("asking the child's agreement");

    expect(problemsFor(passingChildScenario(), "CH1.R7")).toEqual([]);
  });

  it("R8: missing weight in kg and invented age ranges break the rule", () => {
    const noWeight = passingChildScenario();
    delete patientPhenotype(noWeight)["weight_kg"];
    expect(problemsFor(noWeight, "CH1.R8").join(" ")).toContain("weight in kg");

    const invented = passingChildScenario();
    invented.clinicalObjectives = [
      ...invented.clinicalObjectives,
      "Judge whether the heart rate is normal for her age",
    ];
    expect(problemsFor(invented, "CH1.R8").join(" ")).toContain("does not supply");

    const supplied = passingChildScenario() as unknown as Record<string, unknown>;
    supplied["clinical"] = { vitalRanges: { heartRateBpm: { minimum: 70, maximum: 120 } } };
    (supplied["clinicalObjectives"] as string[]).push("Judge whether the heart rate is normal for her age");
    expect(problemsFor(supplied, "CH1.R8")).toEqual([]);

    expect(problemsFor(passingChildScenario(), "CH1.R8")).toEqual([]);
  });

  it("R9: a child case without the pediatrician reviewer breaks the rule", () => {
    const scenario = passingChildScenario();
    scenario.governance.requiredReviewerRoles = ["clinician"];
    expect(problemsFor(scenario, "CH1.R9")).toHaveLength(1);
    expect(problemsFor(passingChildScenario(), "CH1.R9")).toEqual([]);
  });

  it("R10: suspected abuse without a safeguarding step breaks the rule", () => {
    const scenario = passingChildScenario() as unknown as Record<string, unknown>;
    scenario["clinical"] = { history: ["Bruising patterns raise concern about abuse"] };
    expect(problemsFor(scenario, "CH1.R10")).toHaveLength(1);

    const safeguarded = passingChildScenario() as unknown as Record<string, unknown>;
    safeguarded["clinical"] = {
      history: ["Bruising patterns raise concern about abuse"],
      safeguardingStep: "Tell the designated safeguarding lead today.",
    };
    expect(problemsFor(safeguarded, "CH1.R10")).toEqual([]);
    expect(problemsFor(passingChildScenario(), "CH1.R10")).toEqual([]);
  });

  it("approval validation blocks an approved child case that breaks a rule", () => {
    const scenario = passingChildScenario();
    scenario.actors = scenario.actors.filter((actor) => actor.actorId !== "parent_jules_v1");
    const result = validateScenario({ ...scenario, status: "approved" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.join(" ")).toContain("[CH1.R1]");
  });
});
