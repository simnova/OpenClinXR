/**
 * RV1: the fixed reviewer-specialty list and the child-case predicate the
 * clinical step counts on. Each case here fails without its rule: 17 needs
 * a pediatrician, 18 does not; a stated text/null age is never read as an
 * adult; an adult case with no stated ages needs nothing.
 */
import { describe, expect, it } from "vitest";
import {
  caseNeedsPediatricianClinicalSignoff,
  isReviewerSpecialty,
  pediatricianClinicalSignoffProblem,
  REVIEWER_SPECIALTIES,
} from "@openclinxr/shared-schemas";

function scenarioWith(actors: unknown[]) {
  return { scenarioId: "rv1_case", version: 1, title: "RV1 case", actors };
}

function patient(age: unknown) {
  return { actorId: "patient_rv1", role: "patient", displayName: "Pat", phenotype: { age } };
}

describe("RV1 reviewer specialties", () => {
  it("declares one short fixed list reusing the requiredReviewerRoles words", () => {
    expect([...REVIEWER_SPECIALTIES]).toEqual([
      "pediatrician",
      "clinician",
      "psychometrician",
      "legal",
      "simulation_qa",
    ]);
    expect(isReviewerSpecialty("pediatrician")).toBe(true);
    expect(isReviewerSpecialty("surgeon")).toBe(false);
    expect(isReviewerSpecialty(undefined)).toBe(false);
    expect(isReviewerSpecialty(null)).toBe(false);
  });

  it("age 17 needs a pediatrician and age 18 does not", () => {
    expect(caseNeedsPediatricianClinicalSignoff(scenarioWith([patient(17)]))).toBe(true);
    expect(caseNeedsPediatricianClinicalSignoff(scenarioWith([patient(18)]))).toBe(false);
  });

  it("a non-patient actor under 18 also needs a pediatrician", () => {
    const nurse = { actorId: "nurse_rv1", role: "nurse", displayName: "Nurse", phenotype: { age: 12 } };
    expect(caseNeedsPediatricianClinicalSignoff(scenarioWith([patient(44), nurse]))).toBe(true);
  });

  it("a stated text or null age is not usable and needs a pediatrician", () => {
    expect(caseNeedsPediatricianClinicalSignoff(scenarioWith([patient("twelve")]))).toBe(true);
    expect(caseNeedsPediatricianClinicalSignoff(scenarioWith([patient(null)]))).toBe(true);
    expect(caseNeedsPediatricianClinicalSignoff(scenarioWith([patient(Number.NaN)]))).toBe(true);
  });

  it("an adult case with no stated ages needs no pediatrician", () => {
    const actors = [
      { actorId: "patient_rv1", role: "patient", displayName: "Pat" },
      { actorId: "nurse_rv1", role: "nurse", displayName: "Nurse", phenotype: { body_profile: "adult" } },
    ];
    expect(caseNeedsPediatricianClinicalSignoff(scenarioWith(actors))).toBe(false);
    expect(caseNeedsPediatricianClinicalSignoff(scenarioWith([patient(58)]))).toBe(false);
  });

  it("the problem names the missing pediatrician statement, and clears for pediatrician", () => {
    const child = scenarioWith([patient(9)]);
    expect(pediatricianClinicalSignoffProblem(child, undefined)).toContain("No specialty is stated");
    expect(pediatricianClinicalSignoffProblem(child, undefined)).toContain("pediatrician");
    expect(pediatricianClinicalSignoffProblem(child, "clinician")).toContain(
      "The recorded specialty is clinician, not pediatrician",
    );
    expect(pediatricianClinicalSignoffProblem(child, "pediatrician")).toBeUndefined();
    expect(pediatricianClinicalSignoffProblem(scenarioWith([patient(9)]), "surgeon")).toContain(
      "No specialty is stated",
    );
    expect(pediatricianClinicalSignoffProblem(scenarioWith([patient(40)]), undefined)).toBeUndefined();
    expect(pediatricianClinicalSignoffProblem(scenarioWith([patient(40)]), "clinician")).toBeUndefined();
  });
});
