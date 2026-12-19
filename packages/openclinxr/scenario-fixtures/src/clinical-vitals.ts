/**
 * U6 — the ONE formatter for a case's authored first vital signs.
 *
 * Both chart-vitals resolvers (the factory bundle producer in
 * tools/openclinxr/factory/generated-ed-station-runtime-bundle.ts and the
 * xr-station EHR resolver) call this function; neither keeps its own copy
 * of the formatting. Only an APPROVED case releases its vitals to the
 * chart — for a draft this returns undefined and both resolvers behave
 * exactly as they did before the clinical block existed. Values that were
 * not written are omitted, never invented; units ride with every number.
 */

export type ClinicalInitialVitalsInput = {
  systolicMmHg?: number | null | undefined;
  diastolicMmHg?: number | null | undefined;
  heartRateBpm?: number | null | undefined;
  respiratoryRateBpm?: number | null | undefined;
  temperatureC?: number | null | undefined;
  spo2Percent?: number | null | undefined;
};

export type ApprovedClinicalCaseInput = {
  status?: string | null | undefined;
  /** U7: the resolved case's own title, when a caller holds the case. */
  title?: string | null | undefined;
  /** U7b: the resolved case's own room (learner-view shape), for the plain-words subtitle. */
  environment?: {
    name?: string | null | undefined;
    description?: string | null | undefined;
  } | null | undefined;
  /** U7: the resolved case's actors (learner-view shape), for chart/dialogue readers. */
  actors?: ReadonlyArray<{
    role?: string | null | undefined;
    displayName?: string | null | undefined;
    openingUtterance?: string | null | undefined;
  }> | null | undefined;
  clinical?:
    | {
        initialVitals?: ClinicalInitialVitalsInput | null | undefined;
      }
    | null
    | undefined;
  /**
   * U6b: ready chart text made on the server for an approved case and
   * carried on the learner view (`createLearnerScenarioView`). Learner-side
   * resolvers consume this instead of the clinical block, which learners
   * never receive. Honoured only together with `status: "approved"`, so a
   * forged field on a draft body charts nothing.
   */
  chartInitialVitalsText?: string | null | undefined;
};

function finiteNumber(value: number | null | undefined): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/**
 * Chart text for a set of authored first vitals (any status), or undefined
 * when no vital sign was written. Author/review screens use this to show
 * what the clinician wrote; the chart resolvers use the approved-only
 * wrapper below so a draft's vitals are never released to learners.
 */
export function clinicalInitialVitalsText(
  vitals: ClinicalInitialVitalsInput | null | undefined,
): string | undefined {
  if (!vitals) {
    return undefined;
  }
  const parts: string[] = [];
  const systolic = finiteNumber(vitals.systolicMmHg);
  const diastolic = finiteNumber(vitals.diastolicMmHg);
  if (systolic !== undefined && diastolic !== undefined) {
    parts.push(`BP ${systolic}/${diastolic} mmHg`);
  } else if (systolic !== undefined) {
    parts.push(`Systolic BP ${systolic} mmHg`);
  } else if (diastolic !== undefined) {
    parts.push(`Diastolic BP ${diastolic} mmHg`);
  }
  const heartRate = finiteNumber(vitals.heartRateBpm);
  if (heartRate !== undefined) {
    parts.push(`HR ${heartRate} bpm`);
  }
  const respiratoryRate = finiteNumber(vitals.respiratoryRateBpm);
  if (respiratoryRate !== undefined) {
    parts.push(`RR ${respiratoryRate} breaths/min`);
  }
  const temperature = finiteNumber(vitals.temperatureC);
  if (temperature !== undefined) {
    parts.push(`Temp ${temperature} °C`);
  }
  const spo2 = finiteNumber(vitals.spo2Percent);
  if (spo2 !== undefined) {
    parts.push(`SpO2 ${spo2}%`);
  }
  return parts.length > 0 ? parts.join(", ") : undefined;
}

/**
 * Chart text for an approved case's first vitals, or undefined when the
 * case is not approved or no vital sign was written. A learner view's
 * server-made `chartInitialVitalsText` (U6b) is returned as-is; a full
 * case's clinical block is formatted here as before.
 */
export function approvedClinicalInitialVitalsText(
  input: ApprovedClinicalCaseInput | null | undefined,
): string | undefined {
  if (input?.status !== "approved") {
    return undefined;
  }
  const ready = input.chartInitialVitalsText?.trim();
  if (ready) {
    return ready;
  }
  return clinicalInitialVitalsText(input.clinical?.initialVitals);
}
