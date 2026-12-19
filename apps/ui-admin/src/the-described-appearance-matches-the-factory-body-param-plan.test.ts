import { planBodyParam } from "@openclinxr/factory-stations";
import { assessPatientAppearance } from "@openclinxr/ui-route-admin/new-case-flow";
import { describe, expect, it } from "vitest";

/**
 * U9b item 1: the guided flow's "appearance is described" line must agree
 * with the factory's real body_param plan builder on the same phenotype.
 * The plan input is derived here by the factory's own word rule
 * (phenotype_macros.py: female before male; a token with no female/male
 * signal, such as "child", derives no sex) and garment rule
 * (garmentLayers, else clothing_style as the single garment token).
 */
function planInputOf(phenotype: Record<string, unknown> | undefined): Record<string, unknown> {
  const token =
    typeof phenotype?.["gender_presentation"] === "string"
      ? phenotype["gender_presentation"].toLowerCase()
      : "";
  const sex = token.includes("female") ? "female" : token.includes("male") ? "male" : undefined;
  const layers = Array.isArray(phenotype?.["garmentLayers"])
    ? phenotype["garmentLayers"].filter(
        (layer): layer is string => typeof layer === "string" && layer.length > 0,
      )
    : [];
  const garmentLayers =
    layers.join(",") ||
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
}

function factoryAccepts(phenotype: Record<string, unknown> | undefined): boolean {
  const height = phenotype?.["height_cm"];
  return (
    phenotype !== undefined &&
    Object.keys(phenotype).length > 0 &&
    typeof height === "number" &&
    height > 0 &&
    planBodyParam(planInputOf(phenotype)).issues === undefined
  );
}

describe("the described appearance matches the factory body_param plan", () => {
  const full: Record<string, unknown> = {
    age: 62,
    gender_presentation: "adult_female",
    body_profile: "adult_standard",
    height_cm: 168,
    clothing_style: "clinical_exam_tshirt_chest_pain",
    garmentLayers: ["hospital_gown"],
  };

  it("agrees with planBodyParam on full, child-token, and partial phenotypes", () => {
    const cases: Array<Record<string, unknown> | undefined> = [
      full,
      { ...full, gender_presentation: "child" },
      { ...full, gender_presentation: "child_female", age: 8, height_cm: 125 },
      { ...full, gender_presentation: "adult_female_parent" },
      { ...full, height_cm: 0 },
      { age: 62 },
      { age: 62, height_cm: 170, gender_presentation: "adult_male" },
      { ...full, garmentLayers: [] , clothing_style: undefined },
      undefined,
      {},
    ];
    for (const phenotype of cases) {
      expect(assessPatientAppearance(phenotype as never).accepted).toBe(factoryAccepts(phenotype));
    }
    // The child token in particular: the plan refuses it for lack of sex.
    expect(factoryAccepts({ ...full, gender_presentation: "child" })).toBe(false);
    expect(assessPatientAppearance({ ...full, gender_presentation: "child" } as never).accepted).toBe(false);
  });
});

// NOT TESTED: any bake; the plan builder is dry-run only here.
