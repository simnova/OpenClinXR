import {
  authoredContentIdentity,
  SCENARIO_BANK_INVALID_TRANSITION_ERROR,
  type ScenarioBankRevision,
} from "@openclinxr/domain";
import { describe, expect, it } from "vitest";
import { submitScenarioBankForReview } from "@openclinxr/review-workflow";

const NOW = "2026-09-04T15:00:00.000Z";
const CONTENT = { scenarioId: "ed_chest_pain_priority_v1", title: "Chest pain", version: 1 };

/** Builds the draft revision the submit path starts from. */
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

describe("scenario-bank submit for review", () => {
  it("submits a draft for review without changing its authored content, recording who and when", () => {
    const draft = makeDraft();
    const reviewReady = submitScenarioBankForReview(draft, { actorId: "author_001", now: NOW });
    expect(reviewReady.lifecycle).toBe("review_ready");
    expect(reviewReady.authoredContentIdentity).toBe(draft.authoredContentIdentity);
    expect(reviewReady.authoredContent).toEqual(CONTENT);
    const submission = reviewReady.provenance.at(-1);
    expect(submission?.kind).toBe("mark_review_ready");
    expect(submission?.actorId).toBe("author_001");
    expect(submission?.at).toBe(NOW);
    expect(submission?.from).toBe("draft");
    expect(submission?.to).toBe("review_ready");
  });

  it("refuses to submit a revision that is not a draft, so submitting never approves by itself", () => {
    const approved: ScenarioBankRevision<typeof CONTENT> = {
      ...makeDraft(),
      lifecycle: "approved_version",
    };
    expect(() =>
      submitScenarioBankForReview(approved, { actorId: "author_001", now: NOW }),
    ).toThrow(SCENARIO_BANK_INVALID_TRANSITION_ERROR);

    const retired: ScenarioBankRevision<typeof CONTENT> = {
      ...makeDraft(),
      lifecycle: "retired_version",
    };
    expect(() =>
      submitScenarioBankForReview(retired, { actorId: "author_001", now: NOW }),
    ).toThrow(SCENARIO_BANK_INVALID_TRANSITION_ERROR);
  });

  it("refuses a revision whose authored content no longer matches its identity", () => {
    const stale = makeDraft();
    const tampered: ScenarioBankRevision<typeof CONTENT> = {
      ...stale,
      authoredContent: { ...CONTENT, title: "Changed after drafting" },
    };
    expect(() =>
      submitScenarioBankForReview(tampered, { actorId: "author_001", now: NOW }),
    ).toThrow(/stale/);
  });
});
