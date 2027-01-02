/**
 * U6: the clinician's clinical block is faculty-readable, learner-hidden,
 * and part of the authored identity.
 *
 * Known-good: `facultyScenarioCase` returns the complete case only behind
 * the faculty gate (U5), and the server-issued identity hashes the complete
 * persisted scenario (U5 part 1).
 * Broken link (elephant-5 §2/§4): there was nowhere for history, medicines,
 * allergies, first vitals, examination findings or test results to live, and
 * the learner-view spread in the scenario bank copied a whole scenario
 * (`...scenario`) — a new block would have ridden that spread to learners.
 *
 * Contract: the block appears only in `facultyScenarioCase` (typed fields,
 * exact version, faculty/admin only). Ordinary `Scenario` detail and list
 * responses carry none of it. Editing any clinical field moves the issued
 * identity, so a decision recorded before the edit is stale. A built-in
 * case with no block keeps its U5 identity.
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
const CASE_ID = "clinical_block_case_v1";

const MARKERS = {
  history: "CANARY-U6-HISTORY-11",
  medications: "CANARY-U6-MEDS-22",
  allergies: "CANARY-U6-ALLERGIES-33",
  examination: "CANARY-U6-EXAM-44",
  investigations: "CANARY-U6-TESTS-55",
  diagnosis: "CANARY-U6-DIAGNOSIS-66",
  question: "CANARY-U6-QUESTION-66",
  reply: "CANARY-U6-REPLY-77",
  miss: "CANARY-U6-MISS-88",
} as const;

const VITALS_CANARY = {
  systolicMmHg: 241,
  diastolicMmHg: 147,
  heartRateBpm: 247,
  respiratoryRateBpm: 61,
  temperatureC: 41.7,
  spo2Percent: 83,
};

const FACULTY_QUERY = `
  query FacultyScenarioCase($scenarioId: ID!, $version: Int!) {
    facultyScenarioCase(scenarioId: $scenarioId, version: $version) {
      scenarioId
      version
      authoredContentIdentity
      dialogue { seeds { utterancePhrases caption } utteranceFallback { line } }
      clinical {
        history medications allergies examination investigations diagnosis
        initialVitals {
          systolicMmHg diastolicMmHg heartRateBpm respiratoryRateBpm temperatureC spo2Percent
        }
      }
    }
  }
`;

const DETAIL_QUERY = `
  query ScenarioDetail($scenarioId: ID!, $version: Int!) {
    scenario(scenarioId: $scenarioId, version: $version) {
      scenarioId version title authoredContentIdentity clinicalObjectives equipment
      actors { actorId role displayName }
    }
  }
`;

const LIST_QUERY = `
  query ScenarioBank {
    scenarios { scenarioId version title actors { actorId displayName } }
  }
`;

const SUBMIT_MUTATION = `
  mutation SubmitScenarioReview($input: ScenarioReviewDecisionInput!) {
    submitScenarioReview(input: $input) {
      scenarioId version status authoredContentIdentity
      review { clinical psychometric legal simulationQa }
    }
  }
`;

function caseWithClinical(overrides: Partial<NonNullable<Scenario["clinical"]>> = {}): Scenario {
  return {
    ...edChestPainScenario,
    scenarioId: CASE_ID,
    version: 1,
    status: "draft",
    review: { clinical: "draft", psychometric: "draft", legal: "draft", simulationQa: "draft" },
    dialogue: {
      seeds: [{
        seedId: "onset", actorId: edChestPainScenario.actors[0]!.actorId, expectedTraceTags: ["onset"],
        utterancePhrases: [MARKERS.question], safetyExpectation: "responds_from_visible_facts", caption: MARKERS.reply,
      }],
      utteranceFallback: { line: MARKERS.miss },
    },
    clinical: {
      history: [MARKERS.history],
      medications: [MARKERS.medications],
      allergies: [MARKERS.allergies],
      initialVitals: { ...VITALS_CANARY },
      examination: [MARKERS.examination],
      investigations: [MARKERS.investigations],
      diagnosis: [MARKERS.diagnosis],
      ...overrides,
    },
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

function headersFor(role: "faculty" | "learner") {
  return {
    "content-type": "application/json",
    authorization: `Bearer ${signAuthToken({
      identity: role === "learner"
        ? { subject: "learner_001", role: "learner", learnerId: "learner_001" }
        : { subject: "faculty_reviewer_001", role },
      secret: DEFAULT_DEV_AUTH_SECRET,
    })}`,
  };
}

type Body<T> = { data?: T | null; errors?: Array<{ message: string }> };

async function graphql<T>(
  app: ReturnType<typeof compose>,
  operationName: string,
  query: string,
  variables: Record<string, unknown>,
  role: "faculty" | "learner" = "faculty",
): Promise<{ status: number; body: Body<T> }> {
  const response = await app.request(GRAPHQL_PATH, {
    method: "POST",
    headers: headersFor(role),
    body: JSON.stringify({ query, operationName, variables }),
  });
  return { status: response.status, body: (await response.json()) as Body<T> };
}

async function saveCase(app: ReturnType<typeof compose>, scenario: Scenario) {
  const response = await app.request(routeById("save-authored-scenario").path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ scenario }),
  });
  expect(response.status).toBe(201);
}

type FacultyData = {
  facultyScenarioCase?: {
    authoredContentIdentity?: string | null;
    clinical?: {
      history?: string[];
      medications?: string[];
      allergies?: string[];
      examination?: string[];
      investigations?: string[];
      diagnosis?: string[];
      initialVitals?: {
        systolicMmHg?: number | null;
        diastolicMmHg?: number | null;
        heartRateBpm?: number | null;
        respiratoryRateBpm?: number | null;
        temperatureC?: number | null;
        spo2Percent?: number | null;
      } | null;
    } | null;
  } | null;
  scenario?: { authoredContentIdentity?: string | null } | null;
};

describe("the clinical block in faculty review (U6)", () => {
  it("faculty read every clinical field of the exact version; learners are refused", async () => {
    const app = compose(memorySink());
    await saveCase(app, caseWithClinical());

    const faculty = await graphql<FacultyData>(app, "FacultyScenarioCase", FACULTY_QUERY, {
      scenarioId: CASE_ID,
      version: 1,
    });
    expect(faculty.body.errors).toBeUndefined();
    expect(faculty.body.data?.facultyScenarioCase).toMatchObject({
      dialogue: { seeds: [{ utterancePhrases: [MARKERS.question], caption: MARKERS.reply }], utteranceFallback: { line: MARKERS.miss } },
    });
    const clinical = faculty.body.data?.facultyScenarioCase?.clinical;
    expect(clinical?.history).toEqual([MARKERS.history]);
    expect(clinical?.medications).toEqual([MARKERS.medications]);
    expect(clinical?.allergies).toEqual([MARKERS.allergies]);
    expect(clinical?.examination).toEqual([MARKERS.examination]);
    expect(clinical?.investigations).toEqual([MARKERS.investigations]);
    expect(clinical?.diagnosis).toEqual([MARKERS.diagnosis]);
    expect(clinical?.initialVitals).toEqual({
      systolicMmHg: 241,
      diastolicMmHg: 147,
      heartRateBpm: 247,
      respiratoryRateBpm: 61,
      temperatureC: 41.7,
      spo2Percent: 83,
    });

    const learner = await graphql<FacultyData>(
      app,
      "FacultyScenarioCase",
      FACULTY_QUERY,
      { scenarioId: CASE_ID, version: 1 },
      "learner",
    );
    expect(learner.status).toBe(403);
    expect(JSON.stringify(learner.body)).not.toContain("CANARY-U6");
  });

  it("ordinary Scenario detail and list carry no clinical marker", async () => {
    const app = compose(memorySink());
    await saveCase(app, caseWithClinical());

    for (const [operationName, query] of [
      ["ScenarioDetail", DETAIL_QUERY],
      ["ScenarioBank", LIST_QUERY],
    ] as const) {
      const response = await graphql<FacultyData>(app, operationName, query, {
        scenarioId: CASE_ID,
        version: 1,
      });
      expect(response.body.errors).toBeUndefined();
      const serialized = JSON.stringify(response.body);
      for (const marker of Object.values(MARKERS)) {
        expect(serialized).not.toContain(marker);
      }
      expect(serialized).not.toContain('"clinical":{');
      expect(serialized).not.toContain("247");
      expect(serialized).not.toContain("41.7");
    }
  });

  it("an edit to a clinical field makes an earlier decision stale", async () => {
    const sink = memorySink();
    const app = compose(sink);
    await saveCase(app, caseWithClinical());

    const detail = () =>
      graphql<FacultyData>(app, "ScenarioDetail", DETAIL_QUERY, { scenarioId: CASE_ID, version: 1 });
    const issued = (await detail()).body.data?.scenario?.authoredContentIdentity;
    expect(issued).toMatch(/^[0-9a-f]{8}$/);

    const submit = (identity: string, reviewerRole: string) =>
      graphql(app, "SubmitScenarioReview", SUBMIT_MUTATION, {
        input: {
          scenarioId: CASE_ID,
          version: 1,
          reviewerRole,
          reviewerId: `reviewer_${reviewerRole}`,
          decision: "APPROVED",
          comments: "Clinical block read.",
          evidenceRefs: [`authoredContentIdentity:${identity}`],
        },
      });

    const recorded = await submit(issued as string, "clinical");
    expect(recorded.body.errors).toBeUndefined();
    expect(sink.decisions).toHaveLength(1);

    // Edit one vital sign only.
    await saveCase(app, caseWithClinical({ initialVitals: { ...VITALS_CANARY, heartRateBpm: 246 } }));
    const editedIdentity = (await detail()).body.data?.scenario?.authoredContentIdentity;
    expect(editedIdentity).not.toBe(issued);

    const stale = await submit(issued as string, "psychometric");
    expect(stale.body.errors?.[0]?.message).toMatch(/stale/i);
    expect(sink.decisions).toHaveLength(1);

    const current = await submit(editedIdentity as string, "psychometric");
    expect(current.body.errors).toBeUndefined();
    expect(sink.decisions).toHaveLength(2);
  });

  it("a built-in case with no clinical block keeps its U5 identity", async () => {
    const app = compose(memorySink());
    const detail = await graphql<FacultyData>(app, "ScenarioDetail", DETAIL_QUERY, {
      scenarioId: "ed_chest_pain_priority_v1",
      version: 1,
    });
    expect(detail.body.errors).toBeUndefined();
    expect(detail.body.data?.scenario?.authoredContentIdentity).toBe("1b2d4edd");

    const faculty = await graphql<FacultyData>(app, "FacultyScenarioCase", FACULTY_QUERY, {
      scenarioId: "ed_chest_pain_priority_v1",
      version: 1,
    });
    expect(faculty.body.errors).toBeUndefined();
    expect(faculty.body.data?.facultyScenarioCase?.clinical).toBeNull();
  });
});
