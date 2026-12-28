import { describe, expect, it } from "vitest";
import { caseFieldForFactoryRecipePick, caseNeedsNewDraftVersion, forkScenarioAsNextDraft, validateScenario } from "@openclinxr/shared-schemas";

function scenarioWith(extra: Record<string, unknown> = {}) {
  return {
    scenarioId: "factory_pick_case_v1",
    version: 1,
    title: "Factory pick case",
    status: "draft",
    review: { clinical: "draft", psychometric: "draft", legal: "draft", simulationQa: "draft" },
    clinicalObjectives: ["Assess the patient"],
    actors: [
      {
        actorId: "patient_v1",
        role: "patient",
        displayName: "Test Patient",
        phenotype: { hair_color: "dark_brown", eye_color: "brown", skin_tone: "warm_light" },
      },
    ],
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
    environment: { environmentId: "clinic_room_v1", name: "Clinic room", description: "A clinic room" },
    equipment: ["ecg_monitor"],
    ...extra,
  };
}

const pick = (over: Record<string, unknown>) => ({
  targetId: "patient_v1",
  stepId: "eye_texture",
  param: "colour",
  value: "green",
  source: "person",
  kept: false,
  ...over,
});

describe("factoryRecipe on a case (F1)", () => {
  it("accepts a pick that fills a station param the case does not hold", () => {
    const filled = scenarioWith({ factoryRecipe: { version: 1, picks: [pick({})] } });
    // One home (F2b-2): the case must not hold eye_color for this pick.
    delete (((filled.actors as Array<Record<string, unknown>>)[0] as Record<string, unknown>)["phenotype"] as Record<
      string,
      unknown
    >)["eye_color"];
    expect(validateScenario(filled)).toEqual({ ok: true });
  });

  it("accepts a recorded AI draft record beside the picks (F2)", () => {
    const filled = scenarioWith({
      factoryRecipe: {
        version: 1,
        picks: [pick({ source: "ai" })],
        drafts: [
          {
            seed: "seed-1",
            model: "test-model",
            templateVersion: "recipe-draft-v1",
            inputIdentity: "input-1",
            catalogIdentity: "catalog-1",
            picks: [{ targetId: "patient_v1", stepId: "eye_texture", param: "colour", value: "green" }],
          },
        ],
      },
    });
    delete (((filled.actors as Array<Record<string, unknown>>)[0] as Record<string, unknown>)["phenotype"] as Record<
      string,
      unknown
    >)["eye_color"];
    expect(validateScenario(filled)).toEqual({ ok: true });
  });

  it("accepts a case with no factoryRecipe, exactly as before", () => {
    expect(validateScenario(scenarioWith({}))).toEqual({ ok: true });
  });

  it("refuses a pick whose value is not a string, number or boolean", () => {
    for (const value of [{ nested: true }, ["green"], null]) {
      const result = validateScenario(scenarioWith({ factoryRecipe: { version: 1, picks: [pick({ value })] } }));
      expect(result.ok, JSON.stringify(value)).toBe(false);
    }
  });

  it("refuses a pick that repeats hair colour the case already holds in the phenotype", () => {
    const result = validateScenario(
      scenarioWith({
        factoryRecipe: {
          version: 1,
          picks: [pick({ stepId: "strand_hair", param: "colour", value: "dark_brown" })],
        },
      }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join(" ")).toContain("already holds");
      expect(result.errors.join(" ")).toContain("hair_color");
    }
  });

  it("refuses an eye colour pick that repeats the phenotype eye_color", () => {
    const result = validateScenario(
      scenarioWith({ factoryRecipe: { version: 1, picks: [pick({ value: "brown" })] } }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.join(" ")).toContain("already holds");
  });

  it("F2b-2: refuses a hair colour pick for any value when the case already holds hair colour", () => {
    // hair_color is dark_brown; a strand-hair hex pick is still a pick for a
    // value the case holds (one home), even though the token differs.
    const result = validateScenario(
      scenarioWith({
        factoryRecipe: { version: 1, picks: [pick({ stepId: "strand_hair", param: "colour", value: "#5a4233" })] },
      }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.join(" ")).toContain("already holds");
  });

  it("F2b-2: refuses a skin tone pick with a different value than the case-held skin tone", () => {
    const result = validateScenario(
      scenarioWith({
        factoryRecipe: {
          version: 1,
          picks: [pick({ stepId: "mpfb_bake", param: "skin_tone", value: "deep_warm", source: "ai" })],
        },
      }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.join(" ")).toContain("skin_tone");
  });

  it("F2b-2: refuses an upper pick when the case already asks for the hospital gown", () => {
    const withLayers = scenarioWith({});
    (((withLayers.actors as Array<Record<string, unknown>>)[0] as Record<string, unknown>)["phenotype"] as Record<string, unknown>)[
      "garmentLayers"
    ] = ["hospital_gown"];
    const result = validateScenario({
      ...withLayers,
      factoryRecipe: {
        version: 1,
        picks: [pick({ stepId: "mpfb_bake", param: "upper_mhclo", value: "Scrub_Shirt", source: "ai" })],
      },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.join(" ")).toContain("already holds");
  });

  it("refuses a room pick that repeats the case environmentId", () => {
    const result = validateScenario(
      scenarioWith({
        factoryRecipe: {
          version: 1,
          picks: [pick({ targetId: "room", stepId: "room_chain", param: "environmentId", value: "clinic_room_v1" })],
        },
      }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.join(" ")).toContain("already holds");
  });

  it("refuses an equipment pick that repeats a case equipment entry", () => {
    const result = validateScenario(
      scenarioWith({
        factoryRecipe: {
          version: 1,
          picks: [pick({ targetId: "ecg_monitor", stepId: "equipment_generate", param: "subjectId", value: "ecg_monitor" })],
        },
      }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.join(" ")).toContain("already holds");
  });

  it("refuses two picks for the same station param", () => {
    const result = validateScenario(
      scenarioWith({ factoryRecipe: { version: 1, picks: [pick({}), pick({ value: "blue" })] } }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.join(" ")).toContain("twice");
  });

  it("refuses a pick for a target the case does not hold", () => {
    const result = validateScenario(
      scenarioWith({ factoryRecipe: { version: 1, picks: [pick({ targetId: "nobody_v1" })] } }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.join(" ")).toContain("nobody_v1");
  });
});

describe("F2c-4: the one pick-to-case-field table validateScenario refuses by", () => {
  it("maps every pick flavour to the case field that holds the same thing", () => {
    // Renamed station params (step-specific, as the validator has always read them).
    expect(caseFieldForFactoryRecipePick("eye_texture", "colour")).toBe("eye_color");
    expect(caseFieldForFactoryRecipePick("strand_hair", "colour")).toBe("hair_color");
    expect(caseFieldForFactoryRecipePick("any_step", "pregnancy_weeks")).toBe("gestational_weeks");
    expect(caseFieldForFactoryRecipePick("any_step", "actor_role")).toBe("role");
    // Garment dests are the case's garmentLayers on any step.
    for (const stepId of ["mpfb_bake", "other_step"]) {
      for (const param of ["upper_mhclo", "lower_mhclo", "shoe_mhclo"]) {
        expect(caseFieldForFactoryRecipePick(stepId, param)).toBe("garmentLayers");
      }
    }
    // Everything else reads as itself, on any step (skin/build/hair/eyes/seed/environment).
    expect(caseFieldForFactoryRecipePick("some_other_step", "skin_tone")).toBe("skin_tone");
    expect(caseFieldForFactoryRecipePick("some_other_step", "build")).toBe("build");
    expect(caseFieldForFactoryRecipePick("some_other_step", "hair_style")).toBe("hair_style");
    expect(caseFieldForFactoryRecipePick("some_other_step", "hair_color")).toBe("hair_color");
    expect(caseFieldForFactoryRecipePick("some_other_step", "eye_color")).toBe("eye_color");
    expect(caseFieldForFactoryRecipePick("room_chain", "seed")).toBe("seed");
    expect(caseFieldForFactoryRecipePick("room_chain", "environmentId")).toBe("environmentId");
    expect(caseFieldForFactoryRecipePick("room_chain", "lightingMood")).toBe("lightingMood");
  });

  it("refuses an upper pick on any step when the case holds the hospital gown word", () => {
    const withLayers = scenarioWith({});
    (((withLayers.actors as Array<Record<string, unknown>>)[0] as Record<string, unknown>)["phenotype"] as Record<string, unknown>)[
      "garmentLayers"
    ] = ["hospital_gown"];
    const result = validateScenario({
      ...withLayers,
      factoryRecipe: {
        version: 1,
        picks: [pick({ stepId: "other_step", param: "upper_mhclo", value: "Scrub_Shirt", source: "ai" })],
      },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.join(" ")).toContain("already holds");
  });

  it("CH6: clothing words the recipe cannot use do not block the clothes picks", () => {
    const save = (layers: string[], params: string[]) => {
      const scenario = scenarioWith({});
      (scenario.actors[0] as { phenotype: Record<string, unknown> }).phenotype["garmentLayers"] = layers;
      return validateScenario({
        ...scenario,
        factoryRecipe: {
          version: 1,
          picks: params.map((param) => pick({ stepId: "mpfb_bake", param, value: "some_garment" })),
        },
      });
    };
    expect(save(["casual_top", "open_cardigan"], ["upper_mhclo", "lower_mhclo", "shoe_mhclo"])).toEqual({ ok: true });
    // A gown is worn without trousers; shoes may still be chosen beside it.
    expect(save(["hospital_gown"], ["lower_mhclo"]).ok).toBe(false);
    expect(save(["hospital_gown"], ["shoe_mhclo"])).toEqual({ ok: true });
    expect(save(["casual_top", "hospital_gown"], ["upper_mhclo"]).ok).toBe(false);
  });

  it("refuses a skin pick on any step when the case holds skin_tone", () => {
    const result = validateScenario(
      scenarioWith({
        factoryRecipe: {
          version: 1,
          picks: [pick({ stepId: "other_step", param: "skin_tone", value: "deep_warm", source: "ai" })],
        },
      }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.join(" ")).toContain("already holds");
  });
});

describe("forking an approved case for a new draft (shared save rule)", () => {
  const approved = () =>
    scenarioWith({
      status: "approved",
      review: { clinical: "approved", psychometric: "approved", legal: "approved", simulationQa: "approved" },
      governance: {
        scoreUseLabel: "formative_local_only",
        syntheticCaseDisclosure: "Synthetic",
        validationStage: "stage_1_expert_reviewed",
        validationStageBasis: { kind: "derived_from_review_gate_approvals" },
        validationLimitations: ["x"],
        requiredReviewerRoles: ["clinician"],
        sourceIds: ["src-test"],
        safetyCriticalTraceTags: ["encounter_opening"],
        hiddenFactPolicy: { learnerView: "redact_hidden_facts", disclosureRequiresTrigger: true },
      },
    }) as ReturnType<typeof scenarioWith>;

  it("an approved case and a case with an approved or in-review gate need a new draft version", () => {
    expect(caseNeedsNewDraftVersion(approved() as never)).toBe(true);
    const inReview = scenarioWith({});
    (inReview.review as Record<string, string>)["clinical"] = "in_review";
    expect(caseNeedsNewDraftVersion(inReview as never)).toBe(true);
    expect(caseNeedsNewDraftVersion(scenarioWith({}) as never)).toBe(false);
  });

  it("forking keeps the content, bumps the version, and resets status, review and stage", () => {
    const base = approved();
    const forked = forkScenarioAsNextDraft(base as never) as typeof base;
    expect(forked.version).toBe(base.version + 1);
    expect(forked.status).toBe("draft");
    expect(forked.review).toEqual({ clinical: "draft", psychometric: "draft", legal: "draft", simulationQa: "draft" });
    expect(forked.governance.validationStage).toBe("stage_0_synthetic_draft");
    expect("validationStageBasis" in forked.governance).toBe(false);
    expect(forked.title).toBe(base.title);
    expect(forked.actors).toEqual(base.actors);
    expect(base.version).toBe(1);
    expect(base.status).toBe("approved");
  });
});
