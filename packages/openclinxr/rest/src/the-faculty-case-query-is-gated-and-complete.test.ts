/**
 * U5 part 2: reviewers can read the complete case; nobody else can.
 *
 * Known-good: ScenarioDetail resolves the case and its server-issued
 * identity (U4), and faculty-only GraphQL operations (submitScenarioReview)
 * are refused for non-faculty identities at the route gate.
 * Broken link (elephant-5): the review page showed neither the patient's
 * opening words, hidden facts, rubric, schedule nor touch responses, and
 * there was no typed way to read them — a reviewer approved unseen content.
 *
 * Contract: `facultyScenarioCase` returns the complete content of one exact
 * version (opening words, hidden facts, rubric, timed events, touch
 * responses) only to the roles that may submit a review (faculty/admin,
 * reusing the existing faculty-only operation gate). Ordinary scenario
 * queries and the list stay free of hidden facts.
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
const CASE_ID = "faculty_case_v1";

const FACULTY_CASE_QUERY = `
  query FacultyScenarioCase($scenarioId: ID!, $version: Int!) {
    facultyScenarioCase(scenarioId: $scenarioId, version: $version) {
      scenarioId
      version
      title
      authoredContentIdentity
      clinicalObjectives
      equipment
      actors {
        actorId
        role
        displayName
        demeanor
        age
        openingUtterance
        hiddenFacts
        touchResponses { region responseKind emotion dialogueLine traceTag }
      }
      reviewRubric { rubricId label requiredTraceTags }
      eventSchedule { eventId atSecond actorId tag }
    }
  }
`;

const DETAIL_QUERY = `
  query ScenarioDetail($scenarioId: ID!, $version: Int!) {
    scenario(scenarioId: $scenarioId, version: $version) {
      scenarioId
      version
      title
      authoredContentIdentity
      clinicalObjectives
      equipment
      actors { actorId role displayName demeanor }
    }
  }
`;

const LIST_QUERY = `
  query ScenarioBank {
    scenarios {
      scenarioId
      version
      title
      actors { actorId displayName }
    }
  }
`;

function caseWithCanary(canary: string, version = 1): Scenario {
  return {
    ...edChestPainScenario,
    scenarioId: CASE_ID,
    version,
    status: "draft",
    review: { clinical: "draft", psychometric: "draft", legal: "draft", simulationQa: "draft" },
    actors: edChestPainScenario.actors.map((actor) =>
      actor.role === "patient"
        ? { ...actor, hiddenFacts: [canary, ...(actor.hiddenFacts ?? []).slice(1)] }
        : actor
    ),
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

function headersFor(role: "faculty" | "admin" | "learner") {
  return {
    "content-type": "application/json",
    authorization: `Bearer ${signAuthToken({
      identity: role === "learner"
        ? { subject: "learner_001", role: "learner", learnerId: "learner_001" }
        : { subject: `${role}_reviewer_001`, role },
      secret: DEFAULT_DEV_AUTH_SECRET,
    })}`,
  };
}

type FacultyCaseBody = {
  data?: {
    facultyScenarioCase?: {
      scenarioId?: string;
      version?: number;
      authoredContentIdentity?: string | null;
      actors?: Array<{
        role?: string;
        displayName?: string;
        age?: number | null;
        openingUtterance?: string | null;
        hiddenFacts?: string[];
        touchResponses?: Array<{ region?: string; dialogueLine?: string }>;
      }>;
      reviewRubric?: Array<{ rubricId?: string; label?: string }>;
      eventSchedule?: Array<{ eventId?: string; atSecond?: number; tag?: string }>;
    } | null;
    scenario?: { authoredContentIdentity?: string | null } | null;
    scenarios?: Array<{ scenarioId?: string }>;
  } | null;
  errors?: Array<{ message: string }>;
};

async function graphql(
  app: ReturnType<typeof compose>,
  body: Record<string, unknown>,
  headers: Record<string, string>,
): Promise<{ status: number; body: FacultyCaseBody }> {
  const response = await app.request(GRAPHQL_PATH, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as FacultyCaseBody };
}

async function saveCase(app: ReturnType<typeof compose>, scenario: Scenario) {
  const response = await app.request(routeById("save-authored-scenario").path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ scenario }),
  });
  expect(response.status).toBe(201);
}

const CANARY_V1 = "CANARY-U5 hidden fact version one: night sweats since March";
const CANARY_V2 = "CANARY-U5 hidden fact version two: night sweats since April";

describe("the faculty case query", () => {
  it("returns the complete case for one exact version to a faculty reviewer", async () => {
    const app = compose(memorySink());
    await saveCase(app, caseWithCanary(CANARY_V1, 1));
    await saveCase(app, caseWithCanary(CANARY_V2, 2));

    const detail = await graphql(
      app,
      { query: DETAIL_QUERY, operationName: "ScenarioDetail", variables: { scenarioId: CASE_ID, version: 1 } },
      headersFor("faculty"),
    );
    const detailIdentity = detail.body.data?.scenario?.authoredContentIdentity;
    expect(detailIdentity).toMatch(/^[0-9a-f]{8}$/);

    const v1 = await graphql(
      app,
      { query: FACULTY_CASE_QUERY, operationName: "FacultyScenarioCase", variables: { scenarioId: CASE_ID, version: 1 } },
      headersFor("faculty"),
    );
    expect(v1.status).toBe(200);
    expect(v1.body.errors).toBeUndefined();
    const facultyCase = v1.body.data?.facultyScenarioCase;
    expect(facultyCase).toMatchObject({ scenarioId: CASE_ID, version: 1 });
    expect(facultyCase?.authoredContentIdentity).toBe(detailIdentity);

    const patient = facultyCase?.actors?.find((actor) => actor.role === "patient");
    expect(patient?.openingUtterance).toBe(edChestPainScenario.actors.find((a) => a.role === "patient")?.openingUtterance);
    expect(patient?.hiddenFacts?.[0]).toBe(CANARY_V1);
    expect(patient?.age).toBe(52);
    expect(patient?.touchResponses?.length).toBeGreaterThan(0);
    expect(patient?.touchResponses?.[0]?.dialogueLine).toContain("Ow");
    expect(facultyCase?.reviewRubric?.map((row) => row.label)).toContain("Focused history");
    expect(facultyCase?.eventSchedule?.[0]).toMatchObject({ eventId: "nurse_vitals_change", atSecond: 420 });

    const v2 = await graphql(
      app,
      { query: FACULTY_CASE_QUERY, operationName: "FacultyScenarioCase", variables: { scenarioId: CASE_ID, version: 2 } },
      headersFor("admin"),
    );
    expect(v2.body.errors).toBeUndefined();
    expect(v2.body.data?.facultyScenarioCase?.version).toBe(2);
    expect(v2.body.data?.facultyScenarioCase?.actors?.find((a) => a.role === "patient")?.hiddenFacts?.[0]).toBe(CANARY_V2);
    expect(JSON.stringify(v2.body)).not.toContain(CANARY_V1);
  });

  it("refuses a learner identity, with or without an operation name", async () => {
    const app = compose(memorySink());
    await saveCase(app, caseWithCanary(CANARY_V1, 1));

    const named = await graphql(
      app,
      { query: FACULTY_CASE_QUERY, operationName: "FacultyScenarioCase", variables: { scenarioId: CASE_ID, version: 1 } },
      headersFor("learner"),
    );
    expect(named.status).toBe(403);
    expect(JSON.stringify(named.body)).not.toContain(CANARY_V1);

    const anonymous = await graphql(
      app,
      { query: FACULTY_CASE_QUERY, variables: { scenarioId: CASE_ID, version: 1 } },
      headersFor("learner"),
    );
    expect(anonymous.status).toBe(403);
    expect(JSON.stringify(anonymous.body)).not.toContain(CANARY_V1);
  });

  it("keeps hidden facts out of the ordinary detail and list responses", async () => {
    const app = compose(memorySink());
    await saveCase(app, caseWithCanary(CANARY_V1, 1));

    const detail = await graphql(
      app,
      { query: DETAIL_QUERY, operationName: "ScenarioDetail", variables: { scenarioId: CASE_ID, version: 1 } },
      headersFor("faculty"),
    );
    expect(detail.status).toBe(200);
    expect(JSON.stringify(detail.body)).not.toContain(CANARY_V1);
    expect(JSON.stringify(detail.body)).not.toContain("hiddenFacts");

    const list = await graphql(
      app,
      { query: LIST_QUERY, operationName: "ScenarioBank", variables: {} },
      headersFor("faculty"),
    );
    expect(list.status).toBe(200);
    expect(JSON.stringify(list.body)).not.toContain(CANARY_V1);
    expect(JSON.stringify(list.body)).not.toContain("hiddenFacts");
  });

  it("returns the built-in ED chest pain case content to faculty, and null for an unknown case", async () => {
    const app = compose(memorySink());

    const builtIn = await graphql(
      app,
      {
        query: FACULTY_CASE_QUERY,
        operationName: "FacultyScenarioCase",
        variables: { scenarioId: "ed_chest_pain_priority_v1", version: 1 },
      },
      headersFor("faculty"),
    );
    expect(builtIn.body.errors).toBeUndefined();
    const patient = builtIn.body.data?.facultyScenarioCase?.actors?.find((a) => a.role === "patient");
    expect(patient?.hiddenFacts).toContain("Father died of myocardial infarction at 54");
    const spouse = builtIn.body.data?.facultyScenarioCase?.actors?.find((a) => a.role === "family");
    expect(spouse?.hiddenFacts?.[0]).toContain("skipped blood pressure medication");

    const missing = await graphql(
      app,
      {
        query: FACULTY_CASE_QUERY,
        operationName: "FacultyScenarioCase",
        variables: { scenarioId: "no_such_case_v1", version: 1 },
      },
      headersFor("faculty"),
    );
    expect(missing.body.errors).toBeUndefined();
    expect(missing.body.data?.facultyScenarioCase).toBeNull();
  });
});
