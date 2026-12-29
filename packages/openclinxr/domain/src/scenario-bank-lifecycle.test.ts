import { authoredContentIdentity, snapshotAuthoredContent } from "@domain-lib/authored-content";
import {
  forkDraftFromImmutableVersion,
  markScenarioBankReviewReady,
  retireScenarioBankVersion,
  scenarioStatusForLifecycle,
  SCENARIO_BANK_INVALID_TRANSITION_ERROR,
  type ScenarioBankRevision,
} from "@openclinxr/domain";
import { describe, expect, it } from "vitest";

const NOW = "2026-09-04T12:00:00.000Z";
const CONTENT = { scenarioId: "ed_chest_pain_priority_v1", title: "Chest pain", version: 1 };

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

/**
 * An approved version as the store holds one. Approval itself is not exercised
 * here: it stays with the four-gate sign-off in the API, so this fixture only
 * names the sealed lifecycle state the fork starts from.
 */
function makeApproved<TAuthored>(authoredContent: TAuthored): ScenarioBankRevision<TAuthored> {
  const reviewReady = markScenarioBankReviewReady(makeDraft(authoredContent), { actorId: "author_001", now: NOW });
  return { ...reviewReady, lifecycle: "approved_version" };
}

describe("scenario-bank lifecycle", () => {
  it("maps draft and review-ready to draft status and forks an approved version into the next draft", () => {
    const draft = makeDraft(CONTENT);
    expect(draft.lifecycle).toBe("draft");
    expect(scenarioStatusForLifecycle(draft.lifecycle)).toBe("draft");

    const reviewReady = markScenarioBankReviewReady(draft, { actorId: "author_001", now: NOW });
    expect(reviewReady.lifecycle).toBe("review_ready");
    expect(scenarioStatusForLifecycle(reviewReady.lifecycle)).toBe("draft");
    expect(reviewReady.provenance.map((event) => event.kind)).toEqual(["create_draft", "mark_review_ready"]);

    const approved = makeApproved(CONTENT);
    expect(scenarioStatusForLifecycle(approved.lifecycle)).toBe("approved");

    const forked = forkDraftFromImmutableVersion(
      approved,
      { ...CONTENT, title: "Edited after approval", version: 2 },
      { actorId: "author_001", now: NOW },
    );
    expect(forked.lifecycle).toBe("draft");
    expect(scenarioStatusForLifecycle(forked.lifecycle)).toBe("draft");
    expect(forked.version).toBe(approved.version + 1);
    expect(forked.parentRevisionId).toBe(approved.revisionId);
    expect(forked.authoredContentIdentity).not.toBe(approved.authoredContentIdentity);
    expect(forked.provenance.map((event) => event.kind)).toEqual(["fork_draft"]);
    expect(forked.provenance[0]?.actorId).toBe("author_001");
    expect(forked.provenance[0]?.at).toBe(NOW);
    expect(approved.lifecycle).toBe("approved_version");
    expect(approved.authoredContent).toEqual(CONTENT);
  });

  it("forks into an explicit next version above the copied one when that number is given", () => {
    const approved = makeApproved(CONTENT);
    const forked = forkDraftFromImmutableVersion(
      approved,
      { ...CONTENT, title: "Edited after approval", version: 5 },
      { actorId: "author_001", now: NOW, nextVersion: 5 },
    );
    expect(forked.version).toBe(5);
    expect(forked.parentRevisionId).toBe(approved.revisionId);
    expect(() =>
      forkDraftFromImmutableVersion(approved, { ...CONTENT, version: 1 }, { actorId: "author_001", now: NOW, nextVersion: 1 }),
    ).toThrow(SCENARIO_BANK_INVALID_TRANSITION_ERROR);
  });

  it("refuses stale identity on review-ready and forking from an unsealed version", () => {
    const draft = makeDraft(CONTENT);
    const stale = { ...draft, authoredContentIdentity: "stale-identity" };
    expect(() => markScenarioBankReviewReady(stale, { actorId: "author_001", now: NOW })).toThrow(
      "Scenario bank approval authored content identity is stale for the revision under review.",
    );

    const reviewReady = markScenarioBankReviewReady(draft, { actorId: "author_001", now: NOW });
    expect(() =>
      forkDraftFromImmutableVersion(draft, { ...CONTENT, version: 2 }, { actorId: "author_001", now: NOW }),
    ).toThrow(SCENARIO_BANK_INVALID_TRANSITION_ERROR);
    expect(() =>
      forkDraftFromImmutableVersion(reviewReady, { ...CONTENT, version: 2 }, { actorId: "author_001", now: NOW }),
    ).toThrow(SCENARIO_BANK_INVALID_TRANSITION_ERROR);
  });

  it("retires an approved version, seals its content, and still forks from it", () => {
    const original = {
      scenarioId: "ed_chest_pain_priority_v1",
      title: "Chest pain",
      version: 1,
      actor: { name: "Maya", notes: ["baseline"] },
    };
    const approved = makeApproved(original);
    const retired = retireScenarioBankVersion(approved, { actorId: "faculty_001", now: NOW });
    expect(retired.lifecycle).toBe("retired_version");
    expect(scenarioStatusForLifecycle(retired.lifecycle)).toBe("retired");
    expect(retired.provenance.map((event) => event.kind)).toEqual(["create_draft", "mark_review_ready", "retire_version"]);
    expect(retired.provenance.at(-1)?.actorId).toBe("faculty_001");
    expect(retired.provenance.at(-1)?.at).toBe(NOW);
    expect(approved.lifecycle).toBe("approved_version");

    const nested = retired.authoredContent as { actor: { name: string; notes: string[] }; title: string };
    expect(Object.isFrozen(retired.authoredContent)).toBe(true);
    expect(() => {
      nested.actor.name = "Hacked nested";
    }).toThrow();
    expect(() => {
      nested.actor.notes.push("after retire");
    }).toThrow();
    expect(nested.actor.name).toBe("Maya");
    expect(nested.actor.notes).toEqual(["baseline"]);

    const forked = forkDraftFromImmutableVersion(
      retired,
      { ...original, title: "Revived as a draft", version: 2 },
      { actorId: "author_001", now: NOW },
    );
    expect(forked.lifecycle).toBe("draft");
    expect(forked.version).toBe(2);
    expect(forked.parentRevisionId).toBe(retired.revisionId);
  });

  it("refuses retiring a draft or review-ready version", () => {
    const draft = makeDraft(CONTENT);
    const reviewReady = markScenarioBankReviewReady(draft, { actorId: "author_001", now: NOW });
    expect(() => retireScenarioBankVersion(draft, { actorId: "faculty_001", now: NOW })).toThrow(
      SCENARIO_BANK_INVALID_TRANSITION_ERROR,
    );
    expect(() => retireScenarioBankVersion(reviewReady, { actorId: "faculty_001", now: NOW })).toThrow(
      SCENARIO_BANK_INVALID_TRANSITION_ERROR,
    );
  });

  it("keeps the forked draft as a canonical snapshot isolated from the approved original", () => {
    const original = {
      scenarioId: "ed_chest_pain_priority_v1",
      title: "Chest pain",
      version: 1,
      actor: { name: "Maya", notes: ["baseline"] },
      status: "draft",
      review: { clinical: "draft" },
    };
    const approved = makeApproved(original);
    const identityAtCreate = approved.authoredContentIdentity;

    const forked = forkDraftFromImmutableVersion(
      approved,
      { ...original, title: "Edited after approval", version: 2 },
      { actorId: "author_001", now: NOW },
    );
    original.actor.name = "Hacked input";
    original.actor.notes.push("after fork");
    original.title = "Mutated title";
    original.status = "approved";

    expect(approved.authoredContentIdentity).toBe(identityAtCreate);
    expect(authoredContentIdentity(approved.authoredContent)).toBe(identityAtCreate);
    expect(approved.authoredContent).toEqual({
      actor: { name: "Maya", notes: ["baseline"] },
      scenarioId: "ed_chest_pain_priority_v1",
      title: "Chest pain",
      version: 1,
    });
    expect((approved.authoredContent as { status?: string }).status).toBeUndefined();
    expect(forked.authoredContent).toEqual({
      actor: { name: "Maya", notes: ["baseline"] },
      scenarioId: "ed_chest_pain_priority_v1",
      title: "Edited after approval",
      version: 2,
    });
    expect(authoredContentIdentity(forked.authoredContent)).toBe(forked.authoredContentIdentity);
  });
});
