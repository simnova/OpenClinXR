import { authoredScenarioContentIdentity } from "@openclinxr/case-approval";
import { adminGraphqlDocumentByOperationName } from "@openclinxr/graphql/documents";
import type { ApiPersistenceSink, ApiScenarioReviewDecisionRecord } from "@openclinxr/rest";
import { toAdminGraphqlScenario } from "@openclinxr/rest";
import { edChestPainScenario } from "@openclinxr/scenario-fixtures/ed-chest-pain";
import type { Scenario } from "@openclinxr/shared-schemas";
import { describe, expect, it } from "vitest";
import { createApiApp } from "./index.js";

/**
 * API-domain contract for identity-bound faculty review (BothyBoard tsk_cb14bedfb55b0f28).
 *
 * UI slice bfc98fcb hashes the COMPLETE authored scenario minus documented non-authored
 * keys (`review`, `status`, nested `__typename`). Direct GraphQL callers must not promote
 * an obsolete review by omitting that bind. Promotion copies only current-identity gates.
 */

// Golden strings for the identity-bind refusals and evidence prefix: these
// constants are internal to the approval rules, so this test pins their
// exact values instead of importing them.
const AUTHORED_CONTENT_IDENTITY_EVIDENCE_PREFIX = "authoredContentIdentity:";
const STALE_AUTHORED_SCENARIO_REVIEW_IDENTITY_ERROR =
  "Scenario review decision authored content identity is stale for the persisted scenario.";
const MISSING_AUTHORED_SCENARIO_REVIEW_IDENTITY_ERROR =
  "Scenario review decision requires authoredContentIdentity evidence for the persisted scenario.";

const GATES = ["clinical", "psychometric", "legal", "simulationQa"] as const;
const SCENARIO_ID = "stale_identity_case_v1";

function memorySink(): ApiPersistenceSink {
  const store = new Map<string, Scenario>();
  const decisions: ApiScenarioReviewDecisionRecord[] = [];
  return {
    saveAuthoredScenario: (scenario) => {
      store.set(`${scenario.scenarioId}::${scenario.version}`, scenario);
    },
    listAuthoredScenarios: () => Array.from(store.values()),
    getAuthoredScenario: (scenarioId) =>
      Array.from(store.values())
        .filter((scenario) => scenario.scenarioId === scenarioId)
        .sort((left, right) => right.version - left.version)[0],
    saveScenarioReviewDecision: (record) => {
      decisions.push(record);
    },
    listScenarioReviewDecisions: () => decisions,
  };
}

function draftScenario(overrides: Partial<Scenario> = {}): Scenario {
  // CH1 note: this mechanics proof approves through all four gates, so its
  // fixture is the adult ED case; the pediatric fixture's approval is
  // refused while it breaks child-safety rules (CH1.R3/R7/R8).
  return {
    ...edChestPainScenario,
    scenarioId: SCENARIO_ID,
    title: "authored stale_identity_case_v1",
    status: "draft",
    review: {
      clinical: "draft",
      psychometric: "draft",
      legal: "draft",
      simulationQa: "draft",
    },
    // The ED fixture ships stage_1; the save path coerces a client-claimed
    // stage back to the held one, which would move the content identity.
    governance: { ...edChestPainScenario.governance, validationStage: "stage_0_synthetic_draft" },
    ...overrides,
  };
}

function listingIdentity(scenario: Scenario): string {
  // U5: the one identity is computed from the complete persisted scenario;
  // listing dressing and the stripped projection are no longer separate
  // shapes to reproduce here.
  return authoredScenarioContentIdentity(scenario);
}

async function submitReview(
  app: ReturnType<typeof createApiApp>,
  input: {
    scenarioId?: string;
    version?: number;
    reviewerRole: string;
    identity?: string;
    comments?: string;
  },
): Promise<{ status: number; body: { data?: { submitScenarioReview?: { status: string; review: Record<string, string> } }; errors?: Array<{ message: string }> } }> {
  const document = adminGraphqlDocumentByOperationName("SubmitScenarioReview");
  const evidenceRefs = [
    `evidence:${SCENARIO_ID}:${input.reviewerRole}`,
    ...(input.identity === undefined ? [] : [`${AUTHORED_CONTENT_IDENTITY_EVIDENCE_PREFIX}${input.identity}`]),
  ];
  const response = await app.request("/admin/graphql", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      query: document.source,
      operationName: "SubmitScenarioReview",
      variables: {
        input: {
          scenarioId: input.scenarioId ?? SCENARIO_ID,
          version: input.version ?? draftScenario().version,
          reviewerRole: input.reviewerRole,
          reviewerId: `reviewer_${input.reviewerRole}`,
          decision: "APPROVED",
          comments: input.comments ?? `${input.reviewerRole} gate approved for local formative review.`,
          evidenceRefs,
        },
      },
    }),
  });
  return {
    status: response.status,
    body: (await response.json()) as {
      data?: { submitScenarioReview?: { status: string; review: Record<string, string> } };
      errors?: Array<{ message: string }>;
    },
  };
}

async function consideredIds(app: ReturnType<typeof createApiApp>): Promise<string[]> {
  const response = await app.request("/exam-blueprints/step2cs-seed/readiness");
  const body = (await response.json()) as { consideredScenarioIds?: string[] };
  return body.consideredScenarioIds ?? [];
}

describe("the API refuses stale scenario review identity", () => {
  it("submitting for review between sign-offs keeps the sign-offs already given", async () => {
    const draft = draftScenario();
    const app = createApiApp(undefined, memorySink());
    const saved = await app.request("/scenarios", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ scenario: draft }),
    });
    expect(saved.status).toBeLessThan(300);
    const identity = listingIdentity(draft);
    const first = await submitReview(app, { reviewerRole: "clinical", identity });
    expect(first.body.data?.submitScenarioReview?.review["clinical"]).toBe("approved");

    const submitted = await app.request(`/admin/authored-scenarios/${SCENARIO_ID}/versions/${draft.version}/submit-for-review`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ confirm: true }),
    });
    expect(submitted.status).toBe(200);

    const second = await submitReview(app, { reviewerRole: "psychometric", identity });
    expect(second.body.errors).toBeUndefined();
    expect(second.body.data?.submitScenarioReview?.review).toMatchObject({ clinical: "approved", psychometric: "approved" });
  });

  it("hashes complete authored content, not a field subset", () => {
    const base = toAdminGraphqlScenario(draftScenario());
    const titleEdited = toAdminGraphqlScenario(draftScenario({ title: "authored stale_identity_case_v1 (edited stem)" }));
    const environmentEdited = toAdminGraphqlScenario({
      ...draftScenario(),
      environment: { environmentId: "telehealth_home_visit_v1", name: "Home visit", description: "Bay 2" },
    } as Scenario);
    const actor = draftScenario().actors[0]!;
    const nestedEdited = toAdminGraphqlScenario({
      ...draftScenario(),
      actors: [
        {
          ...actor,
          emotionPolicy: {
            ...(actor as { emotionPolicy?: Record<string, string> }).emotionPolicy,
            peakAffect: "panic",
          },
        },
      ],
    } as Scenario);
    const labelsOnly = toAdminGraphqlScenario(
      draftScenario({
        status: "approved",
        review: {
          clinical: "approved",
          psychometric: "approved",
          legal: "changes_requested",
          simulationQa: "approved",
        },
      }),
    );

    expect(authoredScenarioContentIdentity(base)).not.toBe(authoredScenarioContentIdentity(titleEdited));
    expect(authoredScenarioContentIdentity(base)).not.toBe(authoredScenarioContentIdentity(environmentEdited));
    expect(authoredScenarioContentIdentity(base)).not.toBe(authoredScenarioContentIdentity(nestedEdited));
    expect(authoredScenarioContentIdentity(base)).toBe(authoredScenarioContentIdentity(labelsOnly));

    const reordered = Object.fromEntries(
      Object.entries(base as unknown as Record<string, unknown>).reverse(),
    );
    expect(authoredScenarioContentIdentity(base)).toBe(authoredScenarioContentIdentity(reordered));
  });

  it("drops unread root fields from the listing while the issued identity still covers them", () => {
    const withUnreadFields = {
      ...draftScenario(),
      emotionPolicy: { baseline: "anxious", upperBound: "concerned", lowerBound: "neutral", transitions: [] },
      equipmentDecisions: { intentionallyAbsentEquipmentIds: ["ct_scanner"] },
      fixtureSlotPlacements: { patient_chair: { x: 0.25, y: 0, z: -0.85 } },
      startingRequirements: [{ requirementId: "req_1" }],
    } as unknown as Scenario;
    const editedStarting = {
      ...withUnreadFields,
      startingRequirements: [{ requirementId: "req_2" }],
    } as unknown as Scenario;

    const listed = toAdminGraphqlScenario(withUnreadFields) as unknown as Record<string, unknown>;
    expect(listed).not.toHaveProperty("emotionPolicy");
    expect(listed).not.toHaveProperty("equipmentDecisions");
    expect(listed).not.toHaveProperty("fixtureSlotPlacements");
    expect(listed).not.toHaveProperty("startingRequirements");
    // Identity is computed from the complete persisted case, not the copy.
    expect(listed["authoredContentIdentity"]).toBe(authoredScenarioContentIdentity(withUnreadFields));
    expect(listed["authoredContentIdentity"]).not.toBe(authoredScenarioContentIdentity(editedStarting));
    expect(
      (toAdminGraphqlScenario(editedStarting) as unknown as Record<string, unknown>)["authoredContentIdentity"],
    ).not.toBe(listed["authoredContentIdentity"]);
  });

  it("records an approval bound to the current listing identity", async () => {
    const sink = memorySink();
    const app = createApiApp(undefined, sink);
    const scenario = draftScenario();
    await app.request("/scenarios", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ scenario }),
    });

    const identity = listingIdentity(scenario);
    const submitted = await submitReview(app, { reviewerRole: "clinical", identity });
    expect(submitted.status).toBe(200);
    expect(submitted.body.errors).toBeUndefined();
    expect(submitted.body.data?.submitScenarioReview?.review.clinical).toBe("approved");

    const stored = (await Promise.resolve(sink.listScenarioReviewDecisions?.() ?? []))[0];
    expect(authoredContentIdentityFromStored(stored)).toBe(identity);
  });

  it("refuses an approval whose submitted identity no longer matches persisted content", async () => {
    const app = createApiApp(undefined, memorySink());
    const original = draftScenario();
    await app.request("/scenarios", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ scenario: original }),
    });

    const staleIdentity = listingIdentity(original);
    await app.request("/scenarios", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        scenario: draftScenario({ title: "authored stale_identity_case_v1 (edited stem)" }),
      }),
    });

    const submitted = await submitReview(app, { reviewerRole: "clinical", identity: staleIdentity });
    expect(submitted.status).toBe(200);
    expect(submitted.body.errors?.[0]?.message).toContain(STALE_AUTHORED_SCENARIO_REVIEW_IDENTITY_ERROR);
    expect(submitted.body.data?.submitScenarioReview).toBeFalsy();
  });

  it("four current-identity approvals still promote into the exam assembly pool", async () => {
    const sink = memorySink();
    const app = createApiApp(undefined, sink);
    const scenario = draftScenario();
    await app.request("/scenarios", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ scenario }),
    });
    const identity = listingIdentity(scenario);

    for (const reviewerRole of GATES) {
      const submitted = await submitReview(app, { reviewerRole, identity });
      expect(submitted.body.errors).toBeUndefined();
    }

    expect(await consideredIds(app)).toContain(SCENARIO_ID);
    const stored = (await Promise.resolve(sink.listAuthoredScenarios?.() ?? []))
      .find((candidate) => candidate.scenarioId === SCENARIO_ID);
    expect(stored?.status).toBe("approved");
    expect(stored?.governance.validationStage).toBe("stage_1_expert_reviewed");
  });

  it("does not promote leftover gate labels after authored content identity moves", async () => {
    const sink = memorySink();
    const app = createApiApp(undefined, sink);
    const original = draftScenario();
    await app.request("/scenarios", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ scenario: original }),
    });
    const originalIdentity = listingIdentity(original);

    for (const reviewerRole of GATES) {
      const submitted = await submitReview(app, { reviewerRole, identity: originalIdentity });
      expect(submitted.body.errors).toBeUndefined();
    }
    expect(await consideredIds(app)).toContain(SCENARIO_ID);

    const edited = draftScenario({ title: "authored stale_identity_case_v1 (edited stem)" });
    await app.request("/scenarios", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ scenario: edited }),
    });

    const currentIdentity = listingIdentity(edited);
    expect(currentIdentity).not.toBe(originalIdentity);

    const clinicalAgain = await submitReview(app, { reviewerRole: "clinical", identity: currentIdentity });
    expect(clinicalAgain.body.errors).toBeUndefined();
    expect(clinicalAgain.body.data?.submitScenarioReview?.status).not.toBe("APPROVED");
    expect(clinicalAgain.body.data?.submitScenarioReview?.review.psychometric).not.toBe("approved");

    expect(await consideredIds(app)).not.toContain(SCENARIO_ID);
    const stored = (await Promise.resolve(sink.listAuthoredScenarios?.() ?? []))
      .find((candidate) => candidate.scenarioId === SCENARIO_ID);
    expect(stored?.status).not.toBe("approved");
    expect(stored?.review.clinical).toBe("approved");
    expect(stored?.review.psychometric).not.toBe("approved");
    expect(stored?.governance.validationStage).not.toBe("stage_1_expert_reviewed");
  });

  it("refuses an identity-less submit and persists no decision", async () => {
    const sink = memorySink();
    const app = createApiApp(undefined, sink);
    await app.request("/scenarios", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ scenario: draftScenario() }),
    });

    const submitted = await submitReview(app, { reviewerRole: "clinical" });
    expect(submitted.status).toBe(200);
    expect(submitted.body.errors?.[0]?.message).toContain(MISSING_AUTHORED_SCENARIO_REVIEW_IDENTITY_ERROR);
    expect(submitted.body.data?.submitScenarioReview).toBeFalsy();
    expect(await Promise.resolve(sink.listScenarioReviewDecisions?.() ?? [])).toEqual([]);
    expect(await consideredIds(app)).not.toContain(SCENARIO_ID);
  });
});

function authoredContentIdentityFromStored(
  record: ApiScenarioReviewDecisionRecord | undefined,
): string | undefined {
  if (record === undefined) {
    return undefined;
  }
  const fromRefs = record.evidenceRefs.find((ref) => ref.startsWith(AUTHORED_CONTENT_IDENTITY_EVIDENCE_PREFIX));
  if (fromRefs !== undefined) {
    return fromRefs.slice(AUTHORED_CONTENT_IDENTITY_EVIDENCE_PREFIX.length);
  }
  const extra = (record as { authoredContentIdentity?: unknown }).authoredContentIdentity;
  return typeof extra === "string" ? extra : undefined;
}
