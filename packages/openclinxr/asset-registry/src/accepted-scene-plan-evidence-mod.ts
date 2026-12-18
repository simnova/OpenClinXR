import type { DurableAcceptedScenePlanRecord } from "./accepted-scene-plan-record.js";
import {
  compareScenePlanEvidence,
  type ObservedScenePlanEvidence,
  type ScenePlanEvidenceConflict,
} from "./scene-plan-admission-comparison.js";

/**
 * REPAIR VERIFICATION for an accepted scene plan: re-accept an invalidated plan
 * from a FRESH OBSERVATION, or refuse. This is the verification remainder of the
 * module surface S6 split (2026-12-18): the durable record declaration moved to
 * `accepted-scene-plan-record.ts` and the admission comparison core refuses on
 * (`compareScenePlanEvidence`, `acknowledgmentBindsPlan`) moved to
 * `scene-plan-admission-comparison.ts` — both are core BEHAVIOUR the shipped
 * freeze/admission/replay path runs. What stays here is evidence-side repair
 * only: no core module imports this file; its sole consumers are the verifier
 * test/tool paths. Verification depends on core, never the reverse.
 *
 * REPAIR IS NOT OVERWRITING. `revalidateAcceptedScenePlan` requires a FRESH OBSERVATION carrying its
 * own observer, timestamp and observed digests, and it produces a NEW record with a new revision and
 * a re-issued acknowledgment. SC-06's required_behavior 3: "Repair requires fresh observation/
 * revalidation, not overwriting sidecars."
 *
 * BROWSER-SAFE. No `node:` builtin: every digest arrives already computed by the server-only half.
 */

function nonblank(value: unknown): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

// ── Repair ──────────────────────────────────────────────────────────────────────────────────────

/**
 * A fresh observation, offered as the basis for re-accepting an invalidated plan.
 *
 * The point of the type is that it CANNOT be satisfied by editing the old record: it carries its own
 * observer, its own timestamp and the digests that were actually seen. `revalidateAcceptedScenePlan`
 * produces a NEW record with a new plan revision and an unset acknowledgment, so re-acceptance is a
 * separate recorded act rather than a sidecar overwrite.
 */
export type FreshScenePlanObservation = {
  observedBy: string;
  observedAtIso: string;
  evidence: ObservedScenePlanEvidence;
  /** The plan revision the fresh observation supports. Must differ from the invalidated one. */
  planRevision: string;
};

export type ScenePlanRevalidation =
  | { status: "revalidated"; record: DurableAcceptedScenePlanRecord }
  | { status: "refused"; reason: string; conflicts: ScenePlanEvidenceConflict[] };

/**
 * Re-accept an invalidated plan FROM A FRESH OBSERVATION, or refuse.
 *
 * Three refusals, and each is a way the "repair" could have been an overwrite:
 *  - the fresh observation still conflicts with the record, so nothing was actually fixed;
 *  - the fresh observation reuses the invalidated plan revision, which is a sidecar edit wearing a
 *    new timestamp;
 *  - the observation names no observer, so nobody is accountable for having looked.
 *
 * The returned record's acknowledgment is deliberately CLEARED to the fresh observer with the new
 * revision, so a reviewer who accepted the old plan has not implicitly accepted this one.
 */
export function revalidateAcceptedScenePlan(
  record: DurableAcceptedScenePlanRecord,
  observation: FreshScenePlanObservation,
): ScenePlanRevalidation {
  if (!nonblank(observation.observedBy)) {
    return {
      status: "refused",
      reason: "a fresh observation must name its observer; an unattributed re-baseline is an overwrite",
      conflicts: [],
    };
  }
  if (!nonblank(observation.observedAtIso)) {
    return {
      status: "refused",
      reason: "a fresh observation must carry the time it was taken",
      conflicts: [],
    };
  }
  // A REPAIR MUST POSTDATE WHAT IT REPAIRS. Without this the three checks above are satisfied by an
  // observation timestamped before the acceptance it replaces — which is not a fresh observation at
  // all, it is an older one relabelled, and it is the shape a re-baseline takes when someone reaches
  // for a record they already had rather than looking again.
  const acceptedAt = Date.parse(record.run.acceptedAtIso);
  const observedAt = Date.parse(observation.observedAtIso);
  if (!Number.isFinite(observedAt)) {
    return {
      status: "refused",
      reason: `the fresh observation's timestamp ${JSON.stringify(observation.observedAtIso)} is not a date`,
      conflicts: [],
    };
  }
  if (Number.isFinite(acceptedAt) && observedAt < acceptedAt) {
    return {
      status: "refused",
      reason:
        `the observation is dated ${observation.observedAtIso} and the plan it repairs was accepted at `
        + `${record.run.acceptedAtIso}. An observation that predates the acceptance is not fresh.`,
      conflicts: [],
    };
  }
  if (observation.planRevision === record.planRevision) {
    return {
      status: "refused",
      reason:
        `the fresh observation reuses plan revision ${record.planRevision}. Re-accepting an invalidated `
        + "plan under its own old revision is exactly the sidecar overwrite this path exists to refuse.",
      conflicts: [],
    };
  }
  const rebased: DurableAcceptedScenePlanRecord = {
    ...record,
    planRevision: observation.planRevision,
    revisions: {
      ...record.revisions,
      solverVersion: observation.evidence.solverVersion ?? record.revisions.solverVersion,
      rigRevision: observation.evidence.rigRevision ?? record.revisions.rigRevision,
      clipRevision: observation.evidence.clipRevision ?? record.revisions.clipRevision,
      geometryRevision: observation.evidence.geometryRevision ?? record.revisions.geometryRevision,
    },
    case: {
      ...record.case,
      caseContentSha256: observation.evidence.caseContentSha256 ?? record.case.caseContentSha256,
    },
    bundle: {
      ...record.bundle,
      bundleSha256: observation.evidence.bundleSha256 ?? record.bundle.bundleSha256,
    },
    instances: record.instances.map((instance) => {
      if (instance.assetPath === undefined) return instance;
      const observed = observation.evidence.assetSha256ByPath[instance.assetPath];
      return observed === undefined ? instance : { ...instance, assetSha256: observed };
    }),
    acknowledgment: {
      acknowledgedBy: observation.observedBy,
      acknowledgedAtIso: observation.observedAtIso,
      acknowledgedPlanRevision: observation.planRevision,
    },
  };
  const residual = compareScenePlanEvidence(rebased, observation.evidence);
  if (residual.length > 0) {
    return {
      status: "refused",
      reason: "the fresh observation still conflicts with the plan, so nothing was repaired",
      conflicts: residual,
    };
  }
  return { status: "revalidated", record: rebased };
}
