import { describe, expect, it } from "vitest";
import { authoredContentIdentity, snapshotAuthoredContent } from "./authored-content-identity.js";
import {
  approveScenarioBankVersion,
  forkDraftFromImmutableVersion,
  markScenarioBankReviewReady,
  retireScenarioBankVersion,
  SCENARIO_BANK_AUTONOMOUS_APPROVAL_ERROR,
  SCENARIO_BANK_INVALID_TRANSITION_ERROR,
  SCENARIO_BANK_PARTIAL_APPROVAL_ERROR,
  SCENARIO_BANK_STALE_APPROVAL_ERROR,
  scenarioStatusForLifecycle,
  type CompletedHumanReview,
  type ScenarioBankRevision,
} from "./scenario-bank-lifecycle.js";

const NOW = "2026-09-04T12:00:00.000Z";
const CONTENT = { scenarioId: "ed_chest_pain_priority_v1", title: "Chest pain", version: 1 };

function completeReview(identity: string, roles: readonly string[] = ["clinical", "psychometric", "legal", "simulationQa"]): CompletedHumanReview {
  return {
    authoredContentIdentity: identity,
    reviewedAt: NOW,
    reviewerId: "faculty_001",
    requiredGateRoles: roles,
    approvedGateRoles: roles,
    autonomousApproval: false,
    scoringClaimed: false,
  };
}

/** Builds the draft revision the lifecycle transitions start from. */
function makeDraft<TAuthored>(authoredContent: TAuthored, scenarioId = CONTENT.scenarioId): ScenarioBankRevision<TAuthored> {
  const identity = authoredContentIdentity(authoredContent);
  return {
    scenarioId,
    revisionId: `rev:${scenarioId}:v1:${identity}`,
    version: 1,
    lifecycle: "draft",
    authoredContentIdentity: identity,
    authoredContent: snapshotAuthoredContent(authoredContent),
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

describe("scenario-bank lifecycle", () => {
  it("walks draft → review-ready → approved-version → retired-version with append-only provenance", () => {
    const draft = makeDraft(CONTENT);
    expect(draft.lifecycle).toBe("draft");
    expect(scenarioStatusForLifecycle(draft.lifecycle)).toBe("draft");

    const reviewReady = markScenarioBankReviewReady(draft, { actorId: "author_001", now: NOW });
    expect(reviewReady.lifecycle).toBe("review_ready");
    expect(scenarioStatusForLifecycle(reviewReady.lifecycle)).toBe("draft");

    const approved = approveScenarioBankVersion(reviewReady, completeReview(reviewReady.authoredContentIdentity), {
      actorId: "faculty_001",
      now: NOW,
    });
    expect(approved.lifecycle).toBe("approved_version");
    expect(scenarioStatusForLifecycle(approved.lifecycle)).toBe("approved");
    expect(approved.notEvidenceFor).toEqual([
      "clinical_validity",
      "exam_equivalence",
      "autonomous_clinical_approval",
      "scoring",
    ]);

    const retired = retireScenarioBankVersion(approved, { actorId: "faculty_001", now: NOW });
    expect(retired.lifecycle).toBe("retired_version");
    expect(scenarioStatusForLifecycle(retired.lifecycle)).toBe("retired");

    expect(retired.provenance.map((event) => event.kind)).toEqual([
      "create_draft",
      "mark_review_ready",
      "approve_version",
      "retire_version",
    ]);
    expect(() => {
      (retired.provenance as ScenarioBankProvenanceEventMutable).push({
        at: NOW,
        from: "retired_version",
        to: "draft",
        kind: "create_draft",
        authoredContentIdentity: retired.authoredContentIdentity,
        actorId: "attacker",
      });
    }).toThrow();
    expect(approved.provenance).toHaveLength(3);
  });

  it("refuses skipped review-ready, stale identity, partial gates, and autonomous approval", () => {
    const draft = makeDraft(CONTENT);
    expect(() =>
      approveScenarioBankVersion(draft, completeReview(draft.authoredContentIdentity), { actorId: "faculty_001", now: NOW }),
    ).toThrow(SCENARIO_BANK_INVALID_TRANSITION_ERROR);

    const reviewReady = markScenarioBankReviewReady(draft, { actorId: "author_001", now: NOW });
    expect(() =>
      approveScenarioBankVersion(reviewReady, completeReview("stale-identity"), { actorId: "faculty_001", now: NOW }),
    ).toThrow(SCENARIO_BANK_STALE_APPROVAL_ERROR);

    expect(() =>
      approveScenarioBankVersion(
        reviewReady,
        {
          ...completeReview(reviewReady.authoredContentIdentity),
          approvedGateRoles: ["clinical"],
        },
        { actorId: "faculty_001", now: NOW },
      ),
    ).toThrow(SCENARIO_BANK_PARTIAL_APPROVAL_ERROR);

    const forged = {
      ...completeReview(reviewReady.authoredContentIdentity),
      autonomousApproval: true,
      scoringClaimed: true,
    } as unknown as CompletedHumanReview;
    expect(() => approveScenarioBankVersion(reviewReady, forged, { actorId: "faculty_001", now: NOW })).toThrow(
      SCENARIO_BANK_AUTONOMOUS_APPROVAL_ERROR,
    );
  });

  it("keeps approved versions immutable and forks edits into new drafts", () => {
    const draft = makeDraft(CONTENT);
    const reviewReady = markScenarioBankReviewReady(draft, { actorId: "author_001", now: NOW });
    const approved = approveScenarioBankVersion(reviewReady, completeReview(reviewReady.authoredContentIdentity), {
      actorId: "faculty_001",
      now: NOW,
    });

    const forked = forkDraftFromImmutableVersion(
      approved,
      { ...CONTENT, title: "Edited after approval", version: 2 },
      { actorId: "author_001", now: NOW },
    );
    expect(forked.lifecycle).toBe("draft");
    expect(forked.version).toBe(approved.version + 1);
    expect(forked.parentRevisionId).toBe(approved.revisionId);
    expect(forked.authoredContentIdentity).not.toBe(approved.authoredContentIdentity);
    expect(approved.lifecycle).toBe("approved_version");
    expect(approved.authoredContent).toEqual(CONTENT);
    expect(Object.isFrozen(approved.authoredContent)).toBe(true);
  });

  it("keeps approved authored content as a canonical snapshot isolated from original and nested mutation", () => {
    const original = {
      scenarioId: "ed_chest_pain_priority_v1",
      title: "Chest pain",
      version: 1,
      actor: { name: "Maya", notes: ["baseline"] },
      status: "draft",
      review: { clinical: "draft" },
    };
    const draft = makeDraft(original);
    const identityAtCreate = draft.authoredContentIdentity;
    original.actor.name = "Hacked input";
    original.actor.notes.push("after create");
    original.title = "Mutated title";
    original.status = "approved";

    const reviewReady = markScenarioBankReviewReady(draft, { actorId: "author_001", now: NOW });
    const approved = approveScenarioBankVersion(reviewReady, completeReview(identityAtCreate), {
      actorId: "faculty_001",
      now: NOW,
    });

    expect(approved.authoredContentIdentity).toBe(identityAtCreate);
    expect(authoredContentIdentity(approved.authoredContent)).toBe(identityAtCreate);
    expect(approved.authoredContent).toEqual({
      actor: { name: "Maya", notes: ["baseline"] },
      scenarioId: "ed_chest_pain_priority_v1",
      title: "Chest pain",
      version: 1,
    });
    expect((approved.authoredContent as { status?: string }).status).toBeUndefined();

    const nested = approved.authoredContent as { actor: { name: string; notes: string[] }; title: string };
    expect(() => {
      nested.actor.name = "Hacked nested";
    }).toThrow();
    expect(() => {
      nested.actor.notes.push("after approve");
    }).toThrow();
    expect(() => {
      nested.title = "Hacked nested title";
    }).toThrow();
    expect(nested.actor.name).toBe("Maya");
    expect(nested.actor.notes).toEqual(["baseline"]);
    expect(authoredContentIdentity(approved.authoredContent)).toBe(approved.authoredContentIdentity);
  });
});

type ScenarioBankProvenanceEventMutable = Array<{
  at: string;
  from: string;
  to: string;
  kind: string;
  authoredContentIdentity: string;
  actorId: string;
}>;
