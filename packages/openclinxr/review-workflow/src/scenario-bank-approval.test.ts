import {
  authoredContentIdentity,
  authoredContentIdentityEvidenceRef,
  type ScenarioBankRevision,
} from "@openclinxr/domain";
import { describe, expect, it } from "vitest";
import {
  bindCompletedHumanReview,
  submitScenarioBankForReview,
  SCENARIO_BANK_PARTIAL_APPROVAL_ERROR,
  SCENARIO_BANK_STALE_APPROVAL_ERROR,
} from "./scenario-bank-approval.js";
import type { ReviewerAttestationVerifier, ReviewerEvidence } from "./scenario-publication.js";

const NOW = "2026-09-04T15:00:00.000Z";
const CONTENT = { scenarioId: "ed_chest_pain_priority_v1", title: "Chest pain", version: 1 };
const REQUIRED = ["clinician", "psychometrician", "legal", "simulation_qa"] as const;

const trustAssertedRole: ReviewerAttestationVerifier = (request) => ({
  verified: true,
  principalId: request.reviewerId,
  roles: [request.assertedRole],
});

const rejectAll: ReviewerAttestationVerifier = (request) => ({
  verified: false,
  reason: `untrusted:${request.reviewerId}`,
});

function reviewer(role: string, identity: string): ReviewerEvidence {
  return {
    reviewerRole: role,
    reviewerId: `${role}-001`,
    decision: "approved",
    comments: `Approved by ${role}.`,
    evidenceRefs: [`evidence:${role}:2026-09-04`, authoredContentIdentityEvidenceRef(identity)],
    reviewedAt: NOW,
  };
}

/** Builds the draft revision the approval path starts from. */
function makeDraft(): ScenarioBankRevision<typeof CONTENT> {
  const identity = authoredContentIdentity(CONTENT);
  return {
    scenarioId: CONTENT.scenarioId,
    revisionId: `rev:${CONTENT.scenarioId}:v1:${identity}`,
    version: 1,
    lifecycle: "draft",
    authoredContentIdentity: identity,
    authoredContent: CONTENT,
    provenance: [
      {
        at: NOW,
        from: null,
        to: "draft",
        kind: "create_draft",
        authoredContentIdentity: identity,
        actorId: "author_001",
      },
    ],
  };
}

function reviewReadyRevision(): ScenarioBankRevision<typeof CONTENT> {
  return submitScenarioBankForReview(makeDraft(), { actorId: "author_001", now: NOW });
}

describe("scenario-bank human review approval", () => {
  it("binds a completed identity-bound human review with every required gate role", () => {
    const reviewReady = reviewReadyRevision();
    const review = bindCompletedHumanReview({
      revision: reviewReady,
      reviewerEvidence: REQUIRED.map((role) => reviewer(role, reviewReady.authoredContentIdentity)),
      requiredGateRoles: REQUIRED,
      attestationVerifier: trustAssertedRole,
    });

    expect(review.authoredContentIdentity).toBe(reviewReady.authoredContentIdentity);
    expect([...review.approvedGateRoles].sort()).toEqual([...REQUIRED].sort());
    expect(review.autonomousApproval).toBe(false);
    expect(review.scoringClaimed).toBe(false);
  });

  it("refuses stale identity, partial gates, missing verifier, and self-declared roles", () => {
    const reviewReady = reviewReadyRevision();
    const identity = reviewReady.authoredContentIdentity;

    expect(() =>
      bindCompletedHumanReview({
        revision: reviewReady,
        reviewerEvidence: REQUIRED.map((role) => reviewer(role, "deadbeef")),
        requiredGateRoles: REQUIRED,
        attestationVerifier: trustAssertedRole,
      }),
    ).toThrow(SCENARIO_BANK_STALE_APPROVAL_ERROR);

    expect(() =>
      bindCompletedHumanReview({
        revision: reviewReady,
        reviewerEvidence: [reviewer("clinician", identity)],
        requiredGateRoles: REQUIRED,
        attestationVerifier: trustAssertedRole,
      }),
    ).toThrow(SCENARIO_BANK_PARTIAL_APPROVAL_ERROR);

    expect(() =>
      bindCompletedHumanReview({
        revision: reviewReady,
        reviewerEvidence: REQUIRED.map((role) => reviewer(role, identity)),
        requiredGateRoles: REQUIRED,
      }),
    ).toThrow(SCENARIO_BANK_PARTIAL_APPROVAL_ERROR);

    expect(() =>
      bindCompletedHumanReview({
        revision: reviewReady,
        reviewerEvidence: REQUIRED.map((role) => reviewer(role, identity)),
        requiredGateRoles: REQUIRED,
        attestationVerifier: rejectAll,
      }),
    ).toThrow(SCENARIO_BANK_PARTIAL_APPROVAL_ERROR);
  });

  it("submits a draft for review without changing its authored content", () => {
    const draft = makeDraft();
    const reviewReady = submitScenarioBankForReview(draft, { actorId: "author_001", now: NOW });
    expect(reviewReady.lifecycle).toBe("review_ready");
    expect(reviewReady.authoredContentIdentity).toBe(draft.authoredContentIdentity);
    expect(reviewReady.authoredContent).toEqual(CONTENT);
  });
});
