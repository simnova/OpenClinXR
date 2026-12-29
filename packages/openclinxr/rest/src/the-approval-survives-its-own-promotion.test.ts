/**
 * U8: an approval must not cancel itself.
 *
 * Defect (live before this test): the four gate approvals bind to
 * `authoredContentIdentity(case)`. After the fourth approval,
 * `nextGovernanceForPromotion` writes `validationStage =
 * stage_1_expert_reviewed` and `governance.validationStageBasis` into the
 * saved case, and both were hashed, so the identity moved and every
 * approval read as stale after a reload.
 *
 * Contract: the identity ignores exactly what the server wrote — when a
 * basis is present the case hashes as if it had no basis and were still at
 * stage_0. The basis belongs to the server: a client-sent basis or an
 * above-stage_0 stage is saved without the basis, at the stage the server
 * already holds for exactly this content, else stage_0. A client therefore
 * cannot fake a basis to keep old approvals after editing a hidden fact,
 * an objective, or the stage. Real edits still stale approvals (U5).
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
const CASE_ID = "approval_survives_promotion_v1";
// Built-in bank case at stage_0, so first-review cloning also exercises the
// stage_0 -> stage_1 promotion write (the ED fixture already ships stage_1).
// CH1 note: the peds asthma built-in used here before now breaks child-safety
// rules (R3/R7/R8) and its approval is refused, so the promotion proof uses
// the adult stage_0 built-in instead; the intent is unchanged.
const BUILT_IN_ID = "adult_abdominal_pain_v1";
const ROLES = ["clinical", "psychometric", "legal", "simulationQa"] as const;

const DETAIL_QUERY = `
  query ScenarioDetail($scenarioId: ID!, $version: Int!) {
    scenario(scenarioId: $scenarioId, version: $version) {
      scenarioId
      version
      status
      authoredContentIdentity
      governance { validationStage }
      review { clinical psychometric legal simulationQa }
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

type StoredWithBasis = Scenario & {
  governance: Scenario["governance"] & { validationStageBasis?: unknown };
};

function baseCase(): Scenario {
  return {
    ...edChestPainScenario,
    scenarioId: CASE_ID,
    version: 1,
    status: "draft",
    review: { clinical: "draft", psychometric: "draft", legal: "draft", simulationQa: "draft" },
    governance: { ...edChestPainScenario.governance, validationStage: "stage_0_synthetic_draft" },
  };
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

function memorySink(): ApiPersistenceSink & {
  decisions: ApiScenarioReviewDecisionRecord[];
  stored: Map<string, StoredWithBasis>;
} {
  const stored = new Map<string, StoredWithBasis>();
  const decisions: ApiScenarioReviewDecisionRecord[] = [];
  return {
    decisions,
    stored,
    saveAuthoredScenario: (scenario) => {
      stored.set(`${scenario.scenarioId}::${scenario.version}`, scenario as StoredWithBasis);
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

type GraphqlBody<T> = { data?: T | null; errors?: Array<{ message: string }> };

type DetailData = {
  scenario?: {
    scenarioId?: string;
    version?: number;
    status?: string;
    authoredContentIdentity?: string | null;
    governance?: { validationStage?: string };
    review?: Record<string, string>;
  } | null;
};

async function graphql<T>(
  app: ReturnType<typeof compose>,
  operationName: string,
  query: string,
  variables: Record<string, unknown>,
): Promise<GraphqlBody<T>> {
  const response = await app.request(GRAPHQL_PATH, {
    method: "POST",
    headers: facultyHeaders(),
    body: JSON.stringify({ query, operationName, variables }),
  });
  return (await response.json()) as GraphqlBody<T>;
}

async function saveCase(app: ReturnType<typeof compose>, scenario: unknown) {
  const response = await app.request(routeById("save-authored-scenario").path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ scenario }),
  });
  expect(response.status).toBe(201);
}

async function detail(app: ReturnType<typeof compose>, scenarioId: string): Promise<NonNullable<DetailData["scenario"]>> {
  const body = await graphql<DetailData>(app, "ScenarioDetail", DETAIL_QUERY, { scenarioId, version: 1 });
  expect(body.errors).toBeUndefined();
  const scenario = body.data?.scenario;
  expect(scenario).toBeTruthy();
  return scenario as NonNullable<DetailData["scenario"]>;
}

async function approveFour(app: ReturnType<typeof compose>, scenarioId: string, identity: string) {
  for (const reviewerRole of ROLES) {
    const submitted = await graphql(app, "SubmitScenarioReview", SUBMIT_MUTATION, {
      input: {
        scenarioId,
        version: 1,
        reviewerRole,
        reviewerId: `reviewer_${reviewerRole}`,
        decision: "APPROVED",
        comments: `${reviewerRole} gate read for formative practice.`,
        evidenceRefs: [`authoredContentIdentity:${identity}`, `evidence:u8:${reviewerRole}`],
      },
    });
    expect(submitted.errors).toBeUndefined();
  }
}

describe("an approval must not cancel itself", () => {
  it("keeps all four approvals current after promotion, in the same app and a new app over the same store", async () => {
    const sink = memorySink();
    const app = compose(sink);
    await saveCase(app, baseCase());
    const before = await detail(app, CASE_ID);
    const identity = before.authoredContentIdentity as string;
    expect(identity).toMatch(/^[0-9a-f]{8}$/);

    await approveFour(app, CASE_ID, identity);

    const stored = sink.stored.get(`${CASE_ID}::1`);
    expect(stored?.status).toBe("approved");
    expect(stored?.governance.validationStage).toBe("stage_1_expert_reviewed");
    expect(stored?.governance.validationStageBasis).toBeDefined();

    const after = await detail(app, CASE_ID);
    expect(after.authoredContentIdentity).toBe(identity);
    expect(after.review).toEqual({
      clinical: "approved",
      psychometric: "approved",
      legal: "approved",
      simulationQa: "approved",
    });

    const reopened = await detail(compose(sink), CASE_ID);
    expect(reopened.authoredContentIdentity).toBe(identity);
    expect(reopened.review).toEqual({
      clinical: "approved",
      psychometric: "approved",
      legal: "approved",
      simulationQa: "approved",
    });
    expect(reopened.governance?.validationStage).toBe("stage_1_expert_reviewed");
  });

  it("keeps all four approvals current for a built-in case cloned on first review", async () => {
    const sink = memorySink();
    const app = compose(sink);
    const before = await detail(app, BUILT_IN_ID);
    const identity = before.authoredContentIdentity as string;
    expect(identity).toMatch(/^[0-9a-f]{8}$/);

    await approveFour(app, BUILT_IN_ID, identity);

    const stored = sink.stored.get(`${BUILT_IN_ID}::1`);
    expect(stored?.governance.validationStage).toBe("stage_1_expert_reviewed");
    expect(stored?.governance.validationStageBasis).toBeDefined();

    const reopened = await detail(compose(sink), BUILT_IN_ID);
    expect(reopened.authoredContentIdentity).toBe(identity);
    expect(reopened.review).toEqual({
      clinical: "approved",
      psychometric: "approved",
      legal: "approved",
      simulationQa: "approved",
    });
  });

  it("does not let a client-sent basis keep old approvals after a hidden-fact edit", async () => {
    const sink = memorySink();
    const app = compose(sink);
    await saveCase(app, baseCase());
    const identity = (await detail(app, CASE_ID)).authoredContentIdentity as string;
    await approveFour(app, CASE_ID, identity);
    const promoted = sink.stored.get(`${CASE_ID}::1`) as StoredWithBasis;

    // Attacker edits a hidden fact and re-attaches the server basis + stage.
    const attacked: StoredWithBasis = {
      ...promoted,
      actors: promoted.actors.map((actor) =>
        actor.role === "patient"
          ? { ...actor, hiddenFacts: ["Edited hidden fact the reviewers never saw", ...(actor.hiddenFacts ?? []).slice(1)] }
          : actor,
      ),
    };
    await saveCase(app, attacked);

    const stored = sink.stored.get(`${CASE_ID}::1`) as StoredWithBasis;
    expect(stored.governance).not.toHaveProperty("validationStageBasis");
    expect(stored.governance.validationStage).toBe("stage_0_synthetic_draft");

    const after = await detail(app, CASE_ID);
    expect(after.authoredContentIdentity).not.toBe(identity);

    const stale = await graphql(app, "SubmitScenarioReview", SUBMIT_MUTATION, {
      input: {
        scenarioId: CASE_ID,
        version: 1,
        reviewerRole: "clinical",
        reviewerId: "reviewer_clinical_again",
        decision: "APPROVED",
        comments: "Trying to record against the pre-edit case with a faked basis.",
        evidenceRefs: [`authoredContentIdentity:${identity}`],
      },
    });
    expect(stale.errors?.[0]?.message).toMatch(/stale/i);
  });

  it("does not let a client-sent basis keep old approvals after an objective edit", async () => {
    const sink = memorySink();
    const app = compose(sink);
    await saveCase(app, baseCase());
    const identity = (await detail(app, CASE_ID)).authoredContentIdentity as string;
    await approveFour(app, CASE_ID, identity);
    const promoted = sink.stored.get(`${CASE_ID}::1`) as StoredWithBasis;

    const attacked: StoredWithBasis = {
      ...promoted,
      clinicalObjectives: [...promoted.clinicalObjectives, "An objective reviewers never approved"],
    };
    await saveCase(app, attacked);

    const stored = sink.stored.get(`${CASE_ID}::1`) as StoredWithBasis;
    expect(stored.governance).not.toHaveProperty("validationStageBasis");
    expect(stored.governance.validationStage).toBe("stage_0_synthetic_draft");
    expect((await detail(app, CASE_ID)).authoredContentIdentity).not.toBe(identity);
  });

  it("keeps the approvals when the approved case is saved again unchanged", async () => {
    const sink = memorySink();
    const app = compose(sink);
    await saveCase(app, baseCase());
    const identity = (await detail(app, CASE_ID)).authoredContentIdentity as string;
    await approveFour(app, CASE_ID, identity);
    const promoted = sink.stored.get(`${CASE_ID}::1`) as StoredWithBasis;

    const withoutBasis: StoredWithBasis = { ...promoted, governance: { ...promoted.governance } };
    delete (withoutBasis.governance as { validationStageBasis?: unknown }).validationStageBasis;
    for (const resaved of [promoted, withoutBasis]) {
      await saveCase(app, resaved);
      const stored = sink.stored.get(`${CASE_ID}::1`) as StoredWithBasis;
      expect(stored.governance).toEqual(promoted.governance);
      expect((await detail(app, CASE_ID)).authoredContentIdentity).toBe(identity);
    }
  });

  it("ignores a client's stage and basis edit: the server's own stage and basis stay", async () => {
    const sink = memorySink();
    const app = compose(sink);
    await saveCase(app, baseCase());
    const identity = (await detail(app, CASE_ID)).authoredContentIdentity as string;
    await approveFour(app, CASE_ID, identity);
    const promoted = sink.stored.get(`${CASE_ID}::1`) as StoredWithBasis;

    // Only the stage and the basis are edited. Neither is the client's to
    // write, so the stored case is still exactly what reviewers approved.
    const attacked: StoredWithBasis = {
      ...promoted,
      governance: {
        ...promoted.governance,
        validationStage: "stage_2_pilot_ready",
        validationStageBasis: { kind: "derived_from_review_gate_approvals", justifyingDecisions: [] },
      } as StoredWithBasis["governance"],
    };
    await saveCase(app, attacked);

    const stored = sink.stored.get(`${CASE_ID}::1`) as StoredWithBasis;
    expect(stored.governance).toEqual(promoted.governance);
    expect((await detail(app, CASE_ID)).authoredContentIdentity).toBe(identity);
  });

  it("a retired case reads ARCHIVED in the detail and the list after a fresh app, with all four approvals recorded", async () => {
    const sink = memorySink();
    const app = compose(sink);
    await saveCase(app, baseCase());
    const identity = (await detail(app, CASE_ID)).authoredContentIdentity as string;
    await approveFour(app, CASE_ID, identity);
    expect(sink.stored.get(`${CASE_ID}::1`)?.status).toBe("approved");

    const retirePath = routeById("retire-scenario-version").path
      .replace(":scenarioId", encodeURIComponent(CASE_ID))
      .replace(":version", "1");
    const retireResponse = await app.request(retirePath, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ confirm: true }),
    });
    expect(retireResponse.status).toBe(200);
    expect(sink.stored.get(`${CASE_ID}::1`)?.status).toBe("retired");
    expect(sink.decisions).toHaveLength(4);

    const reopened = await detail(compose(sink), CASE_ID);
    expect(reopened.status).toBe("ARCHIVED");

    const listBody = await graphql<{ scenarios: Array<{ scenarioId: string; version: number; status: string }> }>(
      compose(sink),
      "Scenarios",
      `query Scenarios { scenarios { scenarioId version status } }`,
      {},
    );
    expect(listBody.errors).toBeUndefined();
    expect(listBody.data?.scenarios.filter((scenario) => scenario.scenarioId === CASE_ID)).toEqual([
      expect.objectContaining({ version: 1, status: "ARCHIVED" }),
    ]);
  });

  it("submitScenarioReview on a retired version is refused in plain words and leaves the stored document unchanged", async () => {
    const sink = memorySink();
    const app = compose(sink);
    await saveCase(app, baseCase());
    const identity = (await detail(app, CASE_ID)).authoredContentIdentity as string;
    await approveFour(app, CASE_ID, identity);

    const retirePath = routeById("retire-scenario-version").path
      .replace(":scenarioId", encodeURIComponent(CASE_ID))
      .replace(":version", "1");
    const retireResponse = await app.request(retirePath, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ confirm: true }),
    });
    expect(retireResponse.status).toBe(200);
    const before = structuredClone(sink.stored.get(`${CASE_ID}::1`));
    const retiredIdentity = (await detail(app, CASE_ID)).authoredContentIdentity as string;

    const refused = await graphql(app, "SubmitScenarioReview", SUBMIT_MUTATION, {
      input: {
        scenarioId: CASE_ID,
        version: 1,
        reviewerRole: "clinical",
        reviewerId: "reviewer_clinical_again",
        decision: "APPROVED",
        comments: "Trying to sign off a retired version again.",
        evidenceRefs: [`authoredContentIdentity:${retiredIdentity}`],
      },
    });
    expect(refused.errors?.[0]?.message).toBe("This version is retired. Start a new version to change it.");
    expect(sink.stored.get(`${CASE_ID}::1`)).toEqual(before);
    expect(sink.decisions).toHaveLength(4);
  });

  it("the GraphQL station queue snapshot does not offer a retired built-in case", async () => {
    const sink = memorySink();
    sink.saveAuthoredScenario?.({ ...edChestPainScenario, status: "retired" });
    const app = compose(sink);
    const body = await graphql<{ createStationRunQueueSnapshot: { queue: { stationQueue: Array<{ scenarioId: string | null }> } } }>(
      app,
      "CreateStationRunQueueSnapshot",
      `mutation CreateStationRunQueueSnapshot($input: CreateStationRunQueueSnapshotInput!) {
        createStationRunQueueSnapshot(input: $input) { queue { stationQueue { scenarioId } } }
      }`,
      { input: {} },
    );
    expect(body.errors).toBeUndefined();
    const scenarioIds = (body.data?.createStationRunQueueSnapshot.queue.stationQueue ?? []).map((station) => station.scenarioId);
    expect(scenarioIds).not.toContain(edChestPainScenario.scenarioId);
  });

  it("strips a client-asserted basis and above-stage_0 stage from a brand-new case", async () => {
    const sink = memorySink();
    const app = compose(sink);
    const forged = baseCase() as StoredWithBasis;
    const attacked: StoredWithBasis = {
      ...forged,
      governance: {
        ...forged.governance,
        validationStage: "stage_3_validated",
        validationStageBasis: { kind: "derived_from_review_gate_approvals", justifyingDecisions: [] },
      } as StoredWithBasis["governance"],
    };
    await saveCase(app, attacked);

    const stored = sink.stored.get(`${CASE_ID}::1`) as StoredWithBasis;
    expect(stored.governance).not.toHaveProperty("validationStageBasis");
    expect(stored.governance.validationStage).toBe("stage_0_synthetic_draft");
  });
});
