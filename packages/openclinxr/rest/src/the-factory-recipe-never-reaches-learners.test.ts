/**
 * F1: a factoryRecipe pick value is authoring record. With a sentinel pick
 * saved on an approved case, no learner route may carry the sentinel (or a
 * factoryRecipe key): the legacy learner list/single, the ed learner
 * scenario, exam blueprint/form reads, and session start. The admin
 * address keeps the full case (faculty counterweight).
 */
import { DEFAULT_DEV_AUTH_SECRET, signAuthToken } from "@openclinxr/auth";
import { edChestPainScenario } from "@openclinxr/scenario-fixtures/ed-chest-pain";
import { createDefaultScenarioRuntime } from "@openclinxr/scenario-runtime";
import type { Scenario } from "@openclinxr/shared-schemas";
import { describe, expect, it } from "vitest";
import { ApiApplication, type ApiPersistenceSink, AUTHORED_CONTENT_IDENTITY_EVIDENCE_PREFIX, authoredScenarioContentIdentity } from "./index.js";
import { registerAuthoringRoutes } from "./routes/authoring-routes.js";
import { registerExamRoutes } from "./routes/exam-routes.js";
import { registerAdminGraphqlRoutes } from "./routes/admin-graphql-routes.js";
import { registerScenarioSceneGenerationRoutes } from "./routes/scenario-scene-generation-routes.js";
import { registerSessionRoutes } from "./routes/session-routes.js";
import { routeById } from "./route-catalog-entry.js";

const SENTINEL = "F1-SENTINEL-PICK-VALUE-7Q";
const CASE_ID = "f1_sentinel_case_v1";
const GRAPHQL_PATH = routeById("admin-graphql-execute").path;

function sentinelCase(): Scenario {
  return {
    ...edChestPainScenario,
    scenarioId: CASE_ID,
    version: 1,
    status: "draft",
    review: { clinical: "draft", psychometric: "draft", legal: "draft", simulationQa: "draft" },
    factoryRecipe: {
      version: 1,
      picks: [{ targetId: "room", stepId: "room_chain", param: "seed", value: SENTINEL, source: "person", kept: true }],
      // F2: the recorded draft (model, picks as given) is authoring record too.
      drafts: [
        {
          seed: SENTINEL,
          model: "sentinel-model",
          templateVersion: "recipe-draft-v1",
          inputIdentity: SENTINEL,
          catalogIdentity: SENTINEL,
          picks: [{ targetId: "room", stepId: "room_chain", param: "seed", value: SENTINEL }],
        },
      ],
    },
  } as Scenario;
}

function memorySink(): ApiPersistenceSink {
  const stored = new Map<string, Scenario>();
  return {
    saveAuthoredScenario: (scenario) => {
      stored.set(`${scenario.scenarioId}::${scenario.version}`, scenario);
    },
    listAuthoredScenarios: () => [...stored.values()],
    getAuthoredScenario: (scenarioId) =>
      [...stored.values()].filter((s) => s.scenarioId === scenarioId).sort((a, b) => b.version - a.version)[0],
  };
}

function compose(persistence: ApiPersistenceSink) {
  return ApiApplication.create()
    .withContext(createDefaultScenarioRuntime(), persistence, { auth: { allowDevDefaultIdentity: true } })
    .withCoreMiddleware()
    .withRoutes((app, ctx) => {
      // Literal /scenarios/ed-chest-pain must win over /scenarios/:scenarioId.
      registerScenarioSceneGenerationRoutes(app, ctx);
      registerAuthoringRoutes(app, ctx);
      registerAdminGraphqlRoutes(app, ctx);
      registerExamRoutes(app, ctx);
      registerSessionRoutes(app, ctx);
    })
    .build().app;
}

function facultyHeaders() {
  return {
    "content-type": "application/json",
    authorization: `Bearer ${signAuthToken({
      identity: { subject: "faculty_001", role: "faculty" },
      secret: DEFAULT_DEV_AUTH_SECRET,
    })}`,
  };
}

function learnerHeaders() {
  return {
    "content-type": "application/json",
    authorization: `Bearer ${signAuthToken({
      identity: { subject: "learner_001", role: "learner", learnerId: "learner_001" },
      secret: DEFAULT_DEV_AUTH_SECRET,
    })}`,
  };
}

const SUBMIT_MUTATION = `
  mutation SubmitScenarioReview($input: ScenarioReviewDecisionInput!) {
    submitScenarioReview(input: $input) {
      scenarioId version status authoredContentIdentity
      review { clinical psychometric legal simulationQa }
    }
  }
`;

async function approveLatest(app: ReturnType<typeof compose>, scenarioId: string) {
  for (const reviewerRole of ["clinical", "psychometric", "legal", "simulationQa"] as const) {
    const current = await app.request(`/admin/authored-scenarios/${encodeURIComponent(scenarioId)}`, {
      headers: facultyHeaders(),
    });
    expect(current.status).toBe(200);
    const currentScenario = ((await current.json()) as { scenario: Scenario }).scenario;
    const identity = authoredScenarioContentIdentity(currentScenario);
    const response = await app.request(GRAPHQL_PATH, {
      method: "POST",
      headers: facultyHeaders(),
      body: JSON.stringify({
        query: SUBMIT_MUTATION,
        operationName: "SubmitScenarioReview",
        variables: {
          input: {
            scenarioId,
            version: currentScenario.version,
            reviewerRole,
            reviewerId: `reviewer_${reviewerRole}`,
            decision: "APPROVED",
            comments: "Whole case read (F1 sentinel test).",
            evidenceRefs: [`${AUTHORED_CONTENT_IDENTITY_EVIDENCE_PREFIX}${identity}`],
          },
        },
      }),
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { errors?: Array<{ message: string }> };
    expect(body.errors ?? []).toEqual([]);
  }
}

describe("factoryRecipe never reaches learners (F1 sentinel)", () => {
  it("no learner route carries the sentinel; the admin address keeps it", async () => {
    const app = compose(memorySink());
    const saved = await app.request("/admin/authored-scenarios", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ scenario: sentinelCase() }),
    });
    expect(saved.status).toBe(201);
    await approveLatest(app, CASE_ID);

    const learnerReads: Array<[string, string, Record<string, string> | undefined]> = [
      ["learner list", "/scenarios", learnerHeaders()],
      ["learner list no token", "/scenarios", undefined],
      ["learner single", `/scenarios/${CASE_ID}`, learnerHeaders()],
      ["learner single faculty token", `/scenarios/${CASE_ID}`, facultyHeaders()],
      ["ed learner scenario", "/scenarios/ed-chest-pain", learnerHeaders()],
      ["default blueprint", routeById("default-exam-blueprint").path, learnerHeaders()],
      ["seed blueprint", routeById("step2cs-seed-exam-blueprint").path, learnerHeaders()],
    ];
    for (const [label, path, headers] of learnerReads) {
      const response = await app.request(path, headers ? { headers } : {});
      const text = await response.text();
      expect(response.status, label).toBe(200);
      expect(text, label).not.toContain(SENTINEL);
      expect(text, label).not.toContain("factoryRecipe");
    }

    const form = await app.request(routeById("create-exam-form").path, {
      method: "POST",
      headers: learnerHeaders(),
      body: JSON.stringify({ examFormId: "form_f1_sentinel", stationCount: 2 }),
    });
    const formText = await form.text();
    expect(form.status).toBe(201);
    expect(formText).not.toContain(SENTINEL);
    expect(formText).not.toContain("factoryRecipe");

    const session = await app.request("/sessions", {
      method: "POST",
      headers: learnerHeaders(),
      body: JSON.stringify({ learnerId: "learner_001", consentAccepted: true, scenarioId: CASE_ID }),
    });
    const sessionText = await session.text();
    expect(session.status).toBe(201);
    expect(sessionText).not.toContain(SENTINEL);
    expect(sessionText).not.toContain("factoryRecipe");

    // Counterweight: faculty on the admin address sees the full case, picks included.
    const admin = await app.request(`/admin/authored-scenarios/${CASE_ID}`, { headers: facultyHeaders() });
    expect(admin.status).toBe(200);
    expect(await admin.text()).toContain(SENTINEL);
  });

  it("a pick that repeats a case-held value is refused at save with a plain reason", async () => {
    const app = compose(memorySink());
    const bad = {
      ...sentinelCase(),
      scenarioId: "f1_duplicate_case_v1",
      factoryRecipe: {
        version: 1,
        picks: [
          {
            targetId: edChestPainScenario.actors[0]?.actorId ?? "patient",
            stepId: "strand_hair",
            param: "colour",
            value: edChestPainScenario.actors[0]?.phenotype?.["hair_color"] as string,
            source: "person" as const,
            kept: false,
          },
        ],
      },
    };
    const response = await app.request("/admin/authored-scenarios", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ scenario: bad }),
    });
    expect(response.status).toBe(400);
    const text = await response.text();
    expect(text).toContain("already holds");
  });
});
