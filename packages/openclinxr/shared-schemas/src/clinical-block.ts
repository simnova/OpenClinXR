import { Type } from "@sinclair/typebox";

/**
 * The clinician-authored clinical block on a Scenario (U6, elephant-5 §2).
 *
 * One optional block: history, medicines, allergies, the first vital signs
 * (units in the field names), examination findings and test results.
 * Absence means "not written yet" — no part is required, and an existing
 * case without the block stays valid and keeps its authored identity.
 *
 * This block is faculty content. It is excluded from learner projections,
 * ordinary GraphQL Scenario responses, prompts, telemetry and public
 * bundles (see the secrecy tests); the only deliberate learner release is
 * the approved case's first vitals on the chart (shared formatter in
 * @openclinxr/scenario-fixtures).
 */

export const CLINICAL_INITIAL_VITALS_RANGES = {
  systolicMmHg: { minimum: 40, maximum: 300, unit: "mmHg" },
  diastolicMmHg: { minimum: 20, maximum: 200, unit: "mmHg" },
  heartRateBpm: { minimum: 20, maximum: 250, unit: "bpm" },
  respiratoryRateBpm: { minimum: 4, maximum: 100, unit: "breaths/min" },
  temperatureC: { minimum: 25, maximum: 45, unit: "°C" },
  spo2Percent: { minimum: 50, maximum: 100, unit: "%" },
} as const;

export type ClinicalInitialVitalsField = keyof typeof CLINICAL_INITIAL_VITALS_RANGES;

const clinicalTextList = (field: string) =>
  Type.Array(Type.String({ minLength: 1 }), { description: `${field}: one non-empty line per entry` });

export const ClinicalInitialVitalsSchema = Type.Object({
  systolicMmHg: Type.Optional(
    Type.Number({
      minimum: CLINICAL_INITIAL_VITALS_RANGES.systolicMmHg.minimum,
      maximum: CLINICAL_INITIAL_VITALS_RANGES.systolicMmHg.maximum,
    }),
  ),
  diastolicMmHg: Type.Optional(
    Type.Number({
      minimum: CLINICAL_INITIAL_VITALS_RANGES.diastolicMmHg.minimum,
      maximum: CLINICAL_INITIAL_VITALS_RANGES.diastolicMmHg.maximum,
    }),
  ),
  heartRateBpm: Type.Optional(
    Type.Number({
      minimum: CLINICAL_INITIAL_VITALS_RANGES.heartRateBpm.minimum,
      maximum: CLINICAL_INITIAL_VITALS_RANGES.heartRateBpm.maximum,
    }),
  ),
  respiratoryRateBpm: Type.Optional(
    Type.Number({
      minimum: CLINICAL_INITIAL_VITALS_RANGES.respiratoryRateBpm.minimum,
      maximum: CLINICAL_INITIAL_VITALS_RANGES.respiratoryRateBpm.maximum,
    }),
  ),
  temperatureC: Type.Optional(
    Type.Number({
      minimum: CLINICAL_INITIAL_VITALS_RANGES.temperatureC.minimum,
      maximum: CLINICAL_INITIAL_VITALS_RANGES.temperatureC.maximum,
    }),
  ),
  spo2Percent: Type.Optional(
    Type.Number({
      minimum: CLINICAL_INITIAL_VITALS_RANGES.spo2Percent.minimum,
      maximum: CLINICAL_INITIAL_VITALS_RANGES.spo2Percent.maximum,
    }),
  ),
});

export const ClinicalBlockSchema = Type.Object({
  history: Type.Optional(clinicalTextList("history")),
  medications: Type.Optional(clinicalTextList("medications")),
  allergies: Type.Optional(clinicalTextList("allergies")),
  initialVitals: Type.Optional(ClinicalInitialVitalsSchema),
  examination: Type.Optional(clinicalTextList("examination")),
  investigations: Type.Optional(clinicalTextList("investigations")),
  /** What is really wrong, one name per entry. Nobody in the case may say one. */
  diagnosis: Type.Optional(clinicalTextList("diagnosis")),
});

const CLINICAL_TEXT_LIST_FIELDS = ["history", "medications", "allergies", "examination", "investigations", "diagnosis"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Plain-word semantic errors for the clinical block: blank list entries and
 * vital signs outside their plausible ranges. Structural type errors stay
 * with the schema validator; this only judges content a clinician typed.
 */
export function clinicalBlockSemanticErrors(value: unknown): string[] {
  if (!isRecord(value) || !isRecord(value["clinical"])) {
    return [];
  }
  const clinical = value["clinical"];
  const errors: string[] = [];
  for (const field of CLINICAL_TEXT_LIST_FIELDS) {
    const entries = clinical[field];
    if (Array.isArray(entries) && entries.some((entry) => typeof entry === "string" && entry.trim().length === 0)) {
      errors.push(`scenario clinical ${field} entries must be non-blank (one item per line, no empty lines)`);
    }
  }
  const vitals = clinical["initialVitals"];
  if (isRecord(vitals)) {
    for (const [field, range] of Object.entries(CLINICAL_INITIAL_VITALS_RANGES) as Array<
      [ClinicalInitialVitalsField, (typeof CLINICAL_INITIAL_VITALS_RANGES)[ClinicalInitialVitalsField]]
    >) {
      const measured = vitals[field];
      if (typeof measured === "number" && (measured < range.minimum || measured > range.maximum)) {
        errors.push(
          `scenario clinical initialVitals ${field} must be between ${range.minimum} and ${range.maximum} ${range.unit}`,
        );
      }
    }
  }
  return errors;
}
