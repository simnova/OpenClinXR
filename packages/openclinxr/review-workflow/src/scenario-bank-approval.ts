import {
  markScenarioBankReviewReady,
  type ScenarioBankRevision,
} from "@openclinxr/domain";

function withOptionalNow(actorId: string, now: string | undefined): { actorId: string; now?: string } {
  return now === undefined ? { actorId } : { actorId, now };
}

/**
 * Mark a draft revision review-ready, recording who submitted it and when in
 * the revision provenance. Submitting never approves: the lifecycle stays a
 * draft for status purposes, and approval remains the four-gate sign-off.
 */
export function submitScenarioBankForReview<TAuthored>(
  revision: ScenarioBankRevision<TAuthored>,
  input: { actorId: string; now?: string },
): ScenarioBankRevision<TAuthored> {
  return markScenarioBankReviewReady(revision, withOptionalNow(input.actorId, input.now));
}
