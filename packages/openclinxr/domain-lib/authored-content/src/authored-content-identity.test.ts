import { describe, expect, it } from "vitest";
import {
  authoredContentIdentity,
  authoredContentIdentityEvidenceRef,
  authoredContentIdentityFromEvidenceRefs,
  snapshotAuthoredContent,
} from "@domain-lib/authored-content";

describe("canonical authored-content identity", () => {
  it("omits root review/status and nested __typename, and is key-order independent", () => {
    const left = {
      scenarioId: "case_v1",
      version: 1,
      title: "Chest pain",
      status: "draft",
      review: { clinical: "draft" },
      actor: { name: "Maya", __typename: "Actor" },
    };
    const right = {
      actor: { name: "Maya" },
      title: "Chest pain",
      version: 1,
      scenarioId: "case_v1",
      status: "approved",
      review: { clinical: "approved" },
    };

    expect(authoredContentIdentity(left)).toBe(authoredContentIdentity(right));
  });

  it("changes when authored content changes", () => {
    const base = { scenarioId: "case_v1", title: "Chest pain", version: 1 };
    const edited = { scenarioId: "case_v1", title: "Chest pain with radiation", version: 1 };
    expect(authoredContentIdentity(base)).not.toBe(authoredContentIdentity(edited));
  });

  it("snapshots JSON-like content so nested mutation of the original input cannot change identity", () => {
    const original = {
      title: "Chest pain",
      actor: { name: "Maya", notes: ["baseline"] },
      status: "draft",
    };
    const snapshot = snapshotAuthoredContent(original);
    original.actor.name = "Hacked";
    original.actor.notes.push("after snapshot");
    original.status = "approved";

    expect(snapshot).toEqual({ actor: { name: "Maya", notes: ["baseline"] }, title: "Chest pain" });
    expect(authoredContentIdentity(snapshot)).toBe(authoredContentIdentity({ title: "Chest pain", actor: { name: "Maya", notes: ["baseline"] } }));
    expect(authoredContentIdentity(snapshot)).not.toBe(authoredContentIdentity(original));
  });

  it("ignores listing dressing and the derived identity field itself", () => {
    // The admin listing dresses a scenario with a `catalog_source:*` source id
    // and the GraphQL layer attaches `authoredContentIdentity`. Neither is
    // authored content: the same persisted case must keep one identity
    // whether the dressed listing copy or the persisted document is hashed.
    const persisted = {
      scenarioId: "case_v1",
      version: 1,
      title: "Chest pain",
      hiddenFacts: ["Pain started upstairs"],
      governance: { sourceIds: ["src-local-authoring-draft"] },
    };
    const dressed = {
      ...persisted,
      authoredContentIdentity: "00000000",
      governance: { sourceIds: ["src-local-authoring-draft", "catalog_source:authored"] },
    };

    expect(authoredContentIdentity(dressed)).toBe(authoredContentIdentity(persisted));
    expect(authoredContentIdentity({ ...persisted, hiddenFacts: ["Pain started downstairs"] }))
      .not.toBe(authoredContentIdentity(persisted));
  });

  it("submitting for review keeps the identity; other lifecycle markers still move it", () => {
    const draft = { scenarioId: "case_v1", version: 1, governance: { sourceIds: ["src-a"] } };
    const marked = (marker: string) => ({ ...draft, governance: { sourceIds: ["src-a", marker] } });
    expect(authoredContentIdentity(marked("lifecycle_submit_for_review:faculty_1@2026-12-29T00:00:00.000Z")))
      .toBe(authoredContentIdentity(draft));
    expect(authoredContentIdentity(marked("lifecycle_retired:faculty_1@2026-12-29T00:00:00.000Z")))
      .not.toBe(authoredContentIdentity(draft));
  });

  it("keeps the pre-U8 identities of cases without a basis (fixed values computed before the change)", () => {
    // Computed with the identity function before the U8 basis handling was
    // added. Cases without a validationStageBasis must hash identically
    // forever, so decisions recorded under these values stay valid.
    const at = (validationStage: string) => ({
      scenarioId: "case_v1",
      version: 1,
      title: "Chest pain",
      governance: { validationStage, sourceIds: ["src-a"] },
    });
    expect(authoredContentIdentity(at("stage_0_synthetic_draft"))).toBe("00cc23e9");
    expect(authoredContentIdentity(at("stage_1_expert_reviewed"))).toBe("242d6085");
    expect(authoredContentIdentity(at("stage_2_pilot_ready"))).toBe("f1c3c74c");
    expect(authoredContentIdentity({ scenarioId: "case_v1", version: 1, title: "Chest pain" })).toBe("d5c5e516");
  });

  it("hashes a case with a server basis as if it had no basis and were still at stage_0", () => {
    const prePromotion = {
      scenarioId: "case_v1",
      version: 1,
      title: "Chest pain",
      governance: { validationStage: "stage_0_synthetic_draft", sourceIds: ["src-a"] },
    };
    const promoted = {
      ...prePromotion,
      governance: {
        validationStage: "stage_1_expert_reviewed",
        sourceIds: ["src-a"],
        validationStageBasis: { kind: "derived_from_review_gate_approvals", derivedAt: "2026-01-01T00:00:00.000Z" },
      },
    };
    // The fourth approval's own promotion must not move the identity.
    expect(authoredContentIdentity(promoted)).toBe(authoredContentIdentity(prePromotion));
    expect(authoredContentIdentity(promoted)).toBe("00cc23e9");

    // Any stage with a basis hashes as stage_0 without one.
    const promotedFurther = {
      ...promoted,
      governance: { ...promoted.governance, validationStage: "stage_2_pilot_ready" },
    };
    expect(authoredContentIdentity(promotedFurther)).toBe("00cc23e9");

    // An undefined basis value is not a basis: the case hashes as written.
    const undefinedBasis = {
      ...prePromotion,
      governance: { ...prePromotion.governance, validationStage: "stage_1_expert_reviewed", validationStageBasis: undefined },
    };
    expect(authoredContentIdentity(undefinedBasis)).toBe("242d6085");

    // A real edit under a basis still moves the identity.
    const editedPromoted = {
      ...promoted,
      hiddenFacts: ["Pain started while carrying shopping upstairs"],
    };
    expect(authoredContentIdentity(editedPromoted)).not.toBe(authoredContentIdentity(promoted));
  });

  it("binds factoryRecipe when present and keeps the old identity when absent (F1)", () => {
    const base = { scenarioId: "case_v1", version: 1, title: "Chest pain" };
    const withRecipe = {
      ...base,
      factoryRecipe: {
        version: 1,
        picks: [{ targetId: "room", stepId: "room_chain", param: "seed", value: 7, source: "person", kept: true }],
      },
    };
    // Absent: the pre-F1 fixed hash, unchanged.
    expect(authoredContentIdentity(base)).toBe("d5c5e516");
    // Present: part of authored content, so the identity moves and an edited
    // recipe needs review again.
    expect(authoredContentIdentity(withRecipe)).not.toBe("d5c5e516");
    const editedRecipe = {
      ...withRecipe,
      factoryRecipe: { version: 1, picks: [{ ...withRecipe.factoryRecipe.picks[0], kept: false }] },
    };
    expect(authoredContentIdentity(editedRecipe)).not.toBe(authoredContentIdentity(withRecipe));
  });

  it("round-trips identity through evidence refs", () => {
    const identity = authoredContentIdentity({ scenarioId: "case_v1", title: "Chest pain" });
    const ref = authoredContentIdentityEvidenceRef(identity);
    expect(authoredContentIdentityFromEvidenceRefs(["evidence:clinical:1", ref])).toBe(identity);
    expect(authoredContentIdentityFromEvidenceRefs(["evidence:clinical:1"])).toBeUndefined();
  });
});
