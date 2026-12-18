import type { DurableAcceptedScenePlanRecord } from "./accepted-scene-plan-record.js";

/**
 * Comparing a frozen plan's bound evidence with what is observed now, for ADMISSION.
 *
 * Surface S6 moved this comparison out of `accepted-scene-plan-evidence-mod.ts`:
 * it is core BEHAVIOUR, not evidence. `reopenFrozenScene`
 * (`frozen-scene-replay-mod.ts`) refuses a reopen on any conflict here and on a
 * stale acknowledgment, and the shipped frame loop acts on that refusal — so
 * the comparison core needs to run stays in core under a name that says what it
 * does. The repair verifier that also consumes it
 * (`revalidateAcceptedScenePlan`, in `accepted-scene-plan-evidence-mod.ts`)
 * depends on this module, never the reverse.
 *
 * THREE OUTCOMES, NOT TWO. `missing`, `corrupt` and `changed` are distinguished because a consumer
 * must act differently on each: missing means the evidence was never retrieved and the question is
 * unanswered; corrupt means something damaged it and a re-run cannot be assumed to fix it; changed
 * means the world moved and the acceptance is stale. Collapsing them into one "invalid" is how a
 * damaged control silently becomes no control.
 *
 * BROWSER-SAFE. No `node:` builtin: every digest arrives already computed by the server-only half.
 */

/**
 * What a consumer actually observed when it went to reopen the plan.
 *
 * Every field is OPTIONAL and its absence is meaningful: an undefined digest means the evidence was
 * not retrieved, which is `missing`, and is a different answer from a digest that came back
 * different, which is `changed`. `corruptPaths` names evidence that was present and unreadable.
 */
export type ObservedScenePlanEvidence = {
  caseContentSha256?: string | undefined;
  bundleSha256?: string | undefined;
  /** sha256 by repo-relative asset path, as observed now. */
  assetSha256ByPath: Record<string, string | undefined>;
  /** Paths that were present but could not be read or decoded. */
  corruptPaths?: readonly string[] | undefined;
  solverVersion?: string | undefined;
  rigRevision?: string | undefined;
  clipRevision?: string | undefined;
  geometryRevision?: string | undefined;
  stationRunId?: string | undefined;
};

export type ScenePlanEvidenceConflictKind = "missing" | "corrupt" | "changed";

export type ScenePlanEvidenceConflict = {
  subject: string;
  kind: ScenePlanEvidenceConflictKind;
  expected: string;
  observed: string;
  detail: string;
};

/**
 * Compare the bytes and revisions a record was accepted against with what is observed now.
 *
 * A `corrupt` finding outranks `changed` for the same subject: bytes that would not decode have no
 * digest to compare, so reporting them as "changed" would invent a comparison nobody made.
 */
export function compareScenePlanEvidence(
  record: DurableAcceptedScenePlanRecord,
  observed: ObservedScenePlanEvidence,
): ScenePlanEvidenceConflict[] {
  const conflicts: ScenePlanEvidenceConflict[] = [];
  const corrupt = new Set(observed.corruptPaths ?? []);

  const compareScalar = (
    subject: string,
    expected: string,
    actual: string | undefined,
    detail: string,
  ): void => {
    if (actual === undefined) {
      conflicts.push({ subject, kind: "missing", expected, observed: "(not retrieved)", detail });
      return;
    }
    if (actual !== expected) {
      conflicts.push({ subject, kind: "changed", expected, observed: actual, detail });
    }
  };

  compareScalar(
    "case.caseContentSha256",
    record.case.caseContentSha256,
    observed.caseContentSha256,
    "the persisted case document the plan was accepted against",
  );
  compareScalar(
    "bundle.bundleSha256",
    record.bundle.bundleSha256,
    observed.bundleSha256,
    "the compiled bundle the plan was accepted against",
  );
  compareScalar(
    "revisions.solverVersion",
    record.revisions.solverVersion,
    observed.solverVersion,
    "a different solver produces a different layout from the same seed",
  );
  compareScalar(
    "revisions.rigRevision",
    record.revisions.rigRevision,
    observed.rigRevision,
    "the rig the frozen clip was retargeted onto",
  );
  compareScalar(
    "revisions.clipRevision",
    record.revisions.clipRevision,
    observed.clipRevision,
    "the locomotion clip the accepted approach played",
  );
  compareScalar(
    "revisions.geometryRevision",
    record.revisions.geometryRevision,
    observed.geometryRevision,
    "the room geometry the route was cleared against",
  );

  for (const instance of record.instances) {
    if (instance.assetPath === undefined || instance.assetSha256 === undefined) continue;
    const subject = `instance.${instance.instanceId}.${instance.assetPath}`;
    if (corrupt.has(instance.assetPath)) {
      conflicts.push({
        subject,
        kind: "corrupt",
        expected: instance.assetSha256,
        observed: "(present, unreadable)",
        detail: "the bytes are on disk and did not decode; a re-run cannot be assumed to fix that",
      });
      continue;
    }
    const actual = observed.assetSha256ByPath[instance.assetPath];
    if (actual === undefined) {
      conflicts.push({
        subject,
        kind: "missing",
        expected: instance.assetSha256,
        observed: "(absent)",
        detail: "the asset the instance loads was not retrieved at all",
      });
      continue;
    }
    if (actual !== instance.assetSha256) {
      conflicts.push({
        subject,
        kind: "changed",
        expected: instance.assetSha256,
        observed: actual,
        detail: "the instance loads different bytes than the plan was accepted against",
      });
    }
  }

  if (observed.stationRunId !== undefined && observed.stationRunId !== record.run.stationRunId) {
    conflicts.push({
      subject: "run.stationRunId",
      kind: "changed",
      expected: record.run.stationRunId,
      observed: observed.stationRunId,
      detail: "an acknowledgment from one run cannot accept another run's geometry",
    });
  }
  return conflicts;
}

/**
 * Does the acknowledgment still bind THIS plan?
 *
 * The counterweight this closes is "changed geometry/plan/version cannot silently reuse
 * acknowledgment": an edit that moves `planRevision` leaves the acknowledgment pointing at a
 * revision that no longer exists, and a reopen that only compared bytes would not notice.
 */
export function acknowledgmentBindsPlan(record: DurableAcceptedScenePlanRecord): boolean {
  return record.acknowledgment.acknowledgedPlanRevision === record.planRevision;
}
