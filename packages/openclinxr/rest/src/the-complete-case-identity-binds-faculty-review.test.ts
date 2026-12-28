/**
 * U5: a faculty decision binds to the complete persisted case.
 *
 * Known-good: submitting with the server-issued identity of the exact saved
 * version is recorded (U4).
 * Broken link (elephant-5): the identity was computed over the stripped admin
 * projection, which drops hidden facts, the review rubric and the event
 * schedule — editing only one of those fields left the identity unchanged, so
 * an old approval stayed current for content the reviewer had never seen.
 *
 * Contract: identity comes from the complete persisted scenario (only the
 * root `review`/`status` workflow keys left out). Editing only a hidden
 * fact, only a rubric row, or only a scheduled event makes the earlier
 * identity stale; an unchanged case keeps its identity and stays valid.
 * Decisions recorded under the old stripped identity are not converted:
 * they simply no longer match and are refused as stale.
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
const CASE_ID = "complete_case_identity_v1";

const DETAIL_QUERY = `
  query ScenarioDetail($scenarioId: ID!, $version: Int!) {
    scenario(scenarioId: $scenarioId, version: $version) {
      scenarioId
      version
      authoredContentIdentity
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

function baseCase(): Scenario {
  const scenario: Scenario = {
    ...edChestPainScenario,
    scenarioId: CASE_ID,
    version: 1,
    status: "draft",
    review: { clinical: "draft", psychometric: "draft", legal: "draft", simulationQa: "draft" },
  };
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

function memorySink(): ApiPersistenceSink & { decisions: ApiScenarioReviewDecisionRecord[]; stored: Map<string, Scenario> } {
  const stored = new Map<string, Scenario>();
  const decisions: ApiScenarioReviewDecisionRecord[] = [];
  return {
    decisions,
    stored,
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

async function saveCase(app: ReturnType<typeof compose>, scenario: Scenario) {
  const response = await app.request(routeById("save-authored-scenario").path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ scenario }),
  });
  expect(response.status).toBe(201);
}

async function issuedIdentity(app: ReturnType<typeof compose>): Promise<string> {
  const body = await graphql<{ scenario?: { authoredContentIdentity?: string | null } | null }>(
    app,
    "ScenarioDetail",
    DETAIL_QUERY,
    { scenarioId: CASE_ID, version: 1 },
  );
  expect(body.errors).toBeUndefined();
  const identity = body.data?.scenario?.authoredContentIdentity;
  expect(identity).toMatch(/^[0-9a-f]{8}$/);
  return identity as string;
}

async function submit(
  app: ReturnType<typeof compose>,
  reviewerRole: string,
  identity: string,
  comments: string,
) {
  return graphql<{ submitScenarioReview?: { status?: string; review?: { clinical?: string } } | null }>(
    app,
    "SubmitScenarioReview",
    SUBMIT_MUTATION,
    {
      input: {
        scenarioId: CASE_ID,
        version: 1,
        reviewerRole,
        reviewerId: `reviewer_${reviewerRole}`,
        decision: "APPROVED",
        comments,
        evidenceRefs: [`authoredContentIdentity:${identity}`, `evidence:complete-case:${reviewerRole}`],
      },
    },
  );
}

async function expectEditToStaleDecision(
  edit: (scenario: Scenario) => Scenario,
): Promise<void> {
  const sink = memorySink();
  const app = compose(sink);
  await saveCase(app, baseCase());
  const originalIdentity = await issuedIdentity(app);

  const recorded = await submit(app, "clinical", originalIdentity, "Clinical content read for formative practice.");
  expect(recorded.errors).toBeUndefined();
  expect(sink.decisions).toHaveLength(1);

  await saveCase(app, edit(baseCase()));
  const editedIdentity = await issuedIdentity(app);
  expect(editedIdentity).not.toBe(originalIdentity);

  const stale = await submit(app, "psychometric", originalIdentity, "Recording against the pre-edit case.");
  expect(stale.errors?.[0]?.message).toMatch(/stale/i);
  expect(sink.decisions).toHaveLength(1);

  // The edited case itself is reviewable under its own new identity.
  const current = await submit(app, "psychometric", editedIdentity, "Psychometric content read for the edited case.");
  expect(current.errors).toBeUndefined();
  expect(sink.decisions).toHaveLength(2);
}

describe("the complete-case identity binds faculty review", () => {
  it("makes a decision stale when only a hidden fact is edited", async () => {
    await expectEditToStaleDecision((scenario) => ({
      ...scenario,
      actors: scenario.actors.map((actor) =>
        actor.role === "patient"
          ? { ...actor, hiddenFacts: ["Pain started while carrying shopping upstairs", ...(actor.hiddenFacts ?? []).slice(1)] }
          : actor
      ),
    }));
  });

  it("makes a decision stale when only a rubric row is edited", async () => {
    await expectEditToStaleDecision((scenario) => ({
      ...scenario,
      reviewRubric: scenario.reviewRubric.map((row, index) =>
        index === 0 ? { ...row, label: `${row.label} (clarified)` } : row
      ),
    }));
  });

  it("makes a decision stale when only a scheduled event is edited", async () => {
    await expectEditToStaleDecision((scenario) => ({
      ...scenario,
      eventSchedule: scenario.eventSchedule.map((event, index) =>
        index === 0 ? { ...event, atSecond: event.atSecond + 30 } : event
      ),
    }));
  });

  it("keeps an unchanged case valid under its issued identity", async () => {
    const sink = memorySink();
    const app = compose(sink);
    await saveCase(app, baseCase());
    const identity = await issuedIdentity(app);

    // Re-saving the identical case does not move the identity.
    await saveCase(app, baseCase());
    expect(await issuedIdentity(app)).toBe(identity);

    const recorded = await submit(app, "clinical", identity, "Unchanged case read for formative practice.");
    expect(recorded.errors).toBeUndefined();
    expect(sink.decisions).toHaveLength(1);
  });

  it("does not promote stale gates after a hidden-fact edit on submit", async () => {
    const sink = memorySink();
    const app = compose(sink);
    await saveCase(app, baseCase());
    const originalIdentity = await issuedIdentity(app);

    for (const reviewerRole of ["clinical", "psychometric", "legal", "simulationQa"]) {
      const submitted = await submit(app, reviewerRole, originalIdentity, `${reviewerRole} gate read.`);
      expect(submitted.errors).toBeUndefined();
    }
    expect(sink.stored.get(`${CASE_ID}::1`)?.status).toBe("approved");

    const edited = baseCase();
    edited.actors = edited.actors.map((actor) =>
      actor.role === "patient"
        ? { ...actor, hiddenFacts: ["Aspirin taken this morning before arrival", ...(actor.hiddenFacts ?? []).slice(1)] }
        : actor
    );
    await saveCase(app, edited);
    const editedIdentity = await issuedIdentity(app);

    const again = await submit(app, "clinical", editedIdentity, "Re-reading the edited hidden fact.");
    expect(again.errors).toBeUndefined();
    const stored = sink.stored.get(`${CASE_ID}::1`);
    expect(stored?.status).not.toBe("approved");
    expect(stored?.review.psychometric).not.toBe("approved");
    expect(stored?.review.legal).not.toBe("approved");
    expect(stored?.review.simulationQa).not.toBe("approved");
  });
});
