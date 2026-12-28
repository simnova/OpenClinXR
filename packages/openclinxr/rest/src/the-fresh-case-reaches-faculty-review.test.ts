/**
 * U4: a newly saved (authored) case reaches faculty review.
 *
 * Known-good: the seed bank's built-in cases resolve ScenarioDetail with a
 * prepared assetReadiness ladder.
 * Broken link (elephant-4 section 3): assetReadiness resolver consulted only
 * the seed bank and threw for a fresh authored id, so the whole detail query
 * failed before the review form could render.
 *
 * Contract: a case with no prepared assets returns an explicit
 * preparationStatus "not_prepared" with null readiness values (nothing
 * invented); built-in cases keep their measured readiness; a scenario that
 * exists nowhere still errors. Review submission binds to the exact saved
 * version through the server-issued authoredContentIdentity; editing the
 * case makes that identity stale and the submit path refuses it.
 */

import { DEFAULT_DEV_AUTH_SECRET } from "@openclinxr/auth";
import { signAuthToken } from "../test/test-auth-token.js";
import { edChestPainScenario } from "@openclinxr/scenario-fixtures/ed-chest-pain";
import type { Scenario } from "@openclinxr/shared-schemas";
import { describe, expect, it } from "vitest";
import {
  ApiApplication,
  type ApiPersistenceSink,
  type ApiScenarioReviewDecisionRecord,
  registerAdminGraphqlRoutes,
  registerAuthoringRoutes,
} from "@openclinxr/rest";
import { routeById } from "@openclinxr/rest/route-catalog";

const GRAPHQL_PATH = routeById("admin-graphql-execute").path;
const FRESH_ID = "fresh_wheeze_review_v1";

const DETAIL_QUERY = `
  query ScenarioDetail($scenarioId: ID!, $version: Int!) {
    scenario(scenarioId: $scenarioId, version: $version) {
      scenarioId
      version
      title
      status
      authoredContentIdentity
      clinicalObjectives
      equipment
      actors { actorId role displayName demeanor }
      environment { environmentId name description }
      assetNeeds { assetId assetType description licenseStatus }
    }
    assetReadiness(scenarioId: $scenarioId, version: $version) {
      scenarioId
      preparationStatus
      devReady
      productionReady
      missingRequiredAssetIds
      blockedAssets { assetId blockers }
      productionBlockedAssets { assetId blockers }
      productionReadinessLadder {
        productionReady
        assetCount
        blockedAssetIds
        blockers
      }
    }
  }
`;

const SUBMIT_MUTATION = `
  mutation SubmitScenarioReview($input: ScenarioReviewDecisionInput!) {
    submitScenarioReview(input: $input) {
      scenarioId
      version
      status
      authoredContentIdentity
      review { clinical psychometric legal simulationQa }
    }
  }
`;

function freshCase(title = "74-year-old woman with a wheeze that will not settle"): Scenario {
  const patient = edChestPainScenario.actors.find((actor) => actor.role === "patient");
  if (!patient) {
    throw new Error("ED fixture must carry a patient actor");
  }
  const scenario: Scenario = {
    ...edChestPainScenario,
    scenarioId: FRESH_ID,
    version: 1,
    title,
    status: "draft",
    review: { clinical: "draft", psychometric: "draft", legal: "draft", simulationQa: "draft" },
    actors: [patient],
  };
  delete scenario.assetNeeds;
  return scenario;
}

function compose(persistence: ApiPersistenceSink) {
  return ApiApplication.create()
    .withContext(undefined, persistence, { auth: { allowDevDefaultIdentity: true } })
    .withCoreMiddleware()
    .withRoutes((app, ctx) => {
      registerAuthoringRoutes(app, ctx);
      registerAdminGraphqlRoutes(app, ctx);
    })
    .build().app;
}

function memorySink(): ApiPersistenceSink & { decisions: ApiScenarioReviewDecisionRecord[] } {
  const stored = new Map<string, Scenario>();
  const decisions: ApiScenarioReviewDecisionRecord[] = [];
  return {
    decisions,
    saveAuthoredScenario: (scenario) => {
      stored.set(`${scenario.scenarioId}::${scenario.version}`, scenario);
    },
    listAuthoredScenarios: () => [...stored.values()],
    getAuthoredScenario: (scenarioId) =>
      [...stored.values()].filter((s) => s.scenarioId === scenarioId).sort((a, b) => b.version - a.version)[0],
    saveScenarioReviewDecision: (record) => {
      decisions.push(record);
    },
    listScenarioReviewDecisions: () => [...decisions],
  };
}

function facultyHeaders() {
  return {
    "content-type": "application/json",
    authorization: `Bearer ${signAuthToken({
      identity: { subject: "faculty_reviewer_001", role: "faculty" },
      secret: DEFAULT_DEV_AUTH_SECRET,
    })}`,
  };
}

type GraphqlBody<T> = {
  data?: T | null;
  errors?: Array<{ message: string }>;
};

type ScenarioDetailData = {
  scenario?: {
    scenarioId?: string;
    version?: number;
    title?: string;
    status?: string;
    authoredContentIdentity?: string | null;
  } | null;
  assetReadiness?: {
    scenarioId?: string;
    preparationStatus?: string;
    devReady?: boolean | null;
    productionReady?: boolean | null;
    missingRequiredAssetIds?: Array<string> | null;
    blockedAssets?: Array<{ assetId: string; blockers: Array<string> }> | null;
    productionBlockedAssets?: Array<{ assetId: string; blockers: Array<string> }> | null;
    productionReadinessLadder?: { blockedAssetIds?: Array<string> } | null;
  } | null;
};

type SubmitReviewData = {
  submitScenarioReview?: {
    scenarioId?: string;
    version?: number;
    status?: string;
    authoredContentIdentity?: string | null;
    review?: { clinical?: string };
  } | null;
};

async function graphql<T>(
  app: ReturnType<typeof compose>,
  operationName: string,
  query: string,
  variables: Record<string, unknown>,
  headers = facultyHeaders(),
): Promise<{ status: number; body: GraphqlBody<T> }> {
  const response = await app.request(GRAPHQL_PATH, {
    method: "POST",
    headers,
    body: JSON.stringify({ query, operationName, variables }),
  });
  return { status: response.status, body: (await response.json()) as GraphqlBody<T> };
}

async function saveCase(app: ReturnType<typeof compose>, scenario: Scenario) {
  const response = await app.request(routeById("save-authored-scenario").path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ scenario }),
  });
  expect(response.status).toBe(201);
}

describe("a newly saved case reaches faculty review", () => {
  it("opens ScenarioDetail for a fresh authored case with an explicit not-prepared readiness", async () => {
    const app = compose(memorySink());
    await saveCase(app, freshCase());

    const { status, body } = await graphql<ScenarioDetailData>(app, "ScenarioDetail", DETAIL_QUERY, {
      scenarioId: FRESH_ID,
      version: 1,
    });

    expect(status).toBe(200);
    expect(body.errors).toBeUndefined();
    expect(body.data?.scenario).toMatchObject({
      scenarioId: FRESH_ID,
      version: 1,
      title: "74-year-old woman with a wheeze that will not settle",
      status: "DRAFT",
    });
    expect(typeof body.data?.scenario?.authoredContentIdentity).toBe("string");
    expect(body.data?.assetReadiness).toEqual({
      scenarioId: FRESH_ID,
      preparationStatus: "not_prepared",
      devReady: null,
      productionReady: null,
      missingRequiredAssetIds: null,
      blockedAssets: null,
      productionBlockedAssets: null,
      productionReadinessLadder: null,
    });
  });

  it("keeps measured readiness for a built-in case and still errors for a case that exists nowhere", async () => {
    const app = compose(memorySink());

    const builtIn = await graphql<ScenarioDetailData>(app, "ScenarioDetail", DETAIL_QUERY, {
      scenarioId: "ed_chest_pain_priority_v1",
      version: 1,
    });
    expect(builtIn.body.errors).toBeUndefined();
    expect(builtIn.body.data?.assetReadiness?.preparationStatus).toBe("prepared");
    expect(typeof builtIn.body.data?.assetReadiness?.devReady).toBe("boolean");
    expect(builtIn.body.data?.assetReadiness?.productionReadinessLadder).toMatchObject({
      blockedAssetIds: expect.any(Array),
    });

    const missing = await graphql<ScenarioDetailData>(app, "ScenarioDetail", DETAIL_QUERY, {
      scenarioId: "no_such_case_v1",
      version: 1,
    });
    expect(missing.body.errors?.length).toBeGreaterThan(0);
    expect(JSON.stringify(missing.body)).not.toContain("not_prepared");
  });

  it("records a review against the exact saved version, then refuses the same identity after an edit", async () => {
    const sink = memorySink();
    const app = compose(sink);
    await saveCase(app, freshCase());

    const detail = await graphql<ScenarioDetailData>(app, "ScenarioDetail", DETAIL_QUERY, { scenarioId: FRESH_ID, version: 1 });
    const identity = detail.body.data?.scenario?.authoredContentIdentity as string;
    expect(identity).toMatch(/^[0-9a-f]{8}$/);

    const submitted = await graphql<SubmitReviewData>(app, "SubmitScenarioReview", SUBMIT_MUTATION, {
      input: {
        scenarioId: FRESH_ID,
        version: 1,
        reviewerRole: "clinical",
        reviewerId: "faculty_reviewer_001",
        decision: "APPROVED",
        comments: "Opening history and objectives read clearly for formative practice.",
        evidenceRefs: [`authoredContentIdentity:${identity}`, "evidence:fresh-case:clinical"],
      },
    });
    expect(submitted.body.errors).toBeUndefined();
    expect(submitted.body.data?.submitScenarioReview).toMatchObject({
      scenarioId: FRESH_ID,
      status: "READY_FOR_REVIEW",
      review: { clinical: "approved" },
      authoredContentIdentity: identity,
    });
    expect(sink.decisions).toHaveLength(1);

    // A later edit of the same version makes the old identity stale.
    await saveCase(app, freshCase("74-year-old woman with a wheeze, retitled after review"));
    const editedDetail = await graphql<ScenarioDetailData>(app, "ScenarioDetail", DETAIL_QUERY, { scenarioId: FRESH_ID, version: 1 });
    expect(editedDetail.body.errors).toBeUndefined();
    expect(editedDetail.body.data?.scenario?.authoredContentIdentity).not.toBe(identity);

    const stale = await graphql<SubmitReviewData>(app, "SubmitScenarioReview", SUBMIT_MUTATION, {
      input: {
        scenarioId: FRESH_ID,
        version: 1,
        reviewerRole: "psychometric",
        reviewerId: "faculty_reviewer_002",
        decision: "APPROVED",
        comments: "Trying to record against the pre-edit version.",
        evidenceRefs: [`authoredContentIdentity:${identity}`, "evidence:fresh-case:psychometric"],
      },
    });
    expect(stale.body.errors?.[0]?.message).toMatch(/stale/i);
    expect(sink.decisions).toHaveLength(1);

    // No identity evidence at all is still refused: the gate is not loosened.
    const missingIdentity = await graphql<SubmitReviewData>(app, "SubmitScenarioReview", SUBMIT_MUTATION, {
      input: {
        scenarioId: FRESH_ID,
        version: 1,
        reviewerRole: "legal",
        reviewerId: "faculty_reviewer_003",
        decision: "APPROVED",
        comments: "Trying to record without binding to the saved version.",
        evidenceRefs: ["evidence:fresh-case:legal"],
      },
    });
    expect(missingIdentity.body.errors?.[0]?.message).toMatch(/requires authoredContentIdentity/i);
    expect(sink.decisions).toHaveLength(1);
  });
});
