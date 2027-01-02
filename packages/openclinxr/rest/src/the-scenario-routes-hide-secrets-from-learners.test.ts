/**
 * U6b/U6c — secrecy at the server for the authored-scenario routes.
 *
 * Known-good: `createLearnerScenarioView` builds the learner view (no
 * clinical block, no hidden facts) in @openclinxr/scenario-fixtures, and the
 * faculty GraphQL case query is faculty-gated (U5/U6).
 * Broken link (U6 review): `GET /scenarios/:id` (and its
 * `/admin/authored-scenarios` catalog twin) returned the FULL authored
 * scenario to every caller; the learner exam source dropped `clinical` in
 * the browser only — after the full case, hidden facts included, had
 * already been sent. No production caller passed a case to the chart
 * vitals resolvers either, so approved vitals never reached the chart.
 *
 * Contract by ADDRESS (U6c — the owner refused U6b's presented-token rule
 * and its shipped dev admin token; there is no token in the website):
 * - LEARNER address `/scenarios` + `/scenarios/:id`: ALWAYS the learner
 *   view, for every role (learner/faculty/admin) and for no token in the
 *   default dev-identity configuration. List and single, versions 1 and 2.
 * - ADMIN address `/admin/authored-scenarios` + `/:id`: the FULL case when
 *   `hasFacultyAccess(identity)` — the local default identity counts, as on
 *   every other admin route, so a tokenless caller in the default
 *   configuration gets the full case; a learner token gets 403.
 * - Learner view: no clinical block, no hidden facts, no canary vitals, and
 *   no manual rubric rows (empty `requiredTraceTags` — the author's
 *   "good performance" lines must not give away marking). Rows WITH tags
 *   stay (xr-runtime-state reads them), as do timed events and trace lines
 *   (exam-assembly tag coverage, xr-runtime-state scheduled-actor surface).
 * - An APPROVED case's learner view carries one ready chart text field
 *   (`chartInitialVitalsText`, made by the shared approved-vitals
 *   formatter), never the clinical block; a draft carries none.
 * - With the dev default identity disabled, a tokenless caller is refused
 *   fail-closed (401, no markers) by the middleware before either address.
 */

import { DEFAULT_DEV_AUTH_SECRET } from "@openclinxr/auth";
import { signAuthToken } from "../test/test-auth-token.js";
import { edChestPainScenario } from "@openclinxr/scenario-fixtures/ed-chest-pain";
import type { Scenario } from "@openclinxr/shared-schemas";
import { describe, expect, it } from "vitest";
import { authoredScenarioContentIdentity } from "@openclinxr/case-approval";
import {
  ApiApplication,
  type ApiPersistenceSink,
  type ApiScenarioReviewDecisionRecord,
  registerAdminGraphqlRoutes,
  registerAuthoringRoutes,
} from "@openclinxr/rest";
import { routeById } from "@openclinxr/rest/route-catalog";

const GRAPHQL_PATH = routeById("admin-graphql-execute").path;
const CATALOG_LIST = routeById("list-authored-scenarios").path;
const CATALOG_GET = routeById("get-authored-scenario").path;
const LEGACY_LIST = "/scenarios";
const LEGACY_GET = "/scenarios/:scenarioId";

const CASE_ID = "u6b_secrecy_case_v1";
const DRAFT_TWIN_ID = "u6b_draft_twin_v1";

const MARKERS = {
  history: "CANARY-U6B-HISTORY-11",
  medications: "CANARY-U6B-MEDS-22",
  allergies: "CANARY-U6B-ALLERGIES-33",
  examination: "CANARY-U6B-EXAM-44",
  investigations: "CANARY-U6B-TESTS-55",
  diagnosis: "CANARY-U6B-DIAGNOSIS-66",
  hiddenFact: "CANARY-U6B-HIDDEN-99",
  rubricManual: "CANARY-U6C-RUBRIC-MANUAL-77",
} as const;

/** A tagged rubric row's marker: tagged rows stay in the learner view. */
const TAGGED_RUBRIC_MARKER = "CANARY-U6C-RUBRIC-TAGGED-88";

const SUBMIT_MUTATION = `
  mutation SubmitScenarioReview($input: ScenarioReviewDecisionInput!) {
    submitScenarioReview(input: $input) {
      scenarioId version status authoredContentIdentity
      review { clinical psychometric legal simulationQa }
    }
  }
`;

function caseVersion(version: number, scenarioId = CASE_ID): Scenario {
  return {
    ...edChestPainScenario,
    scenarioId,
    version,
    status: "draft",
    review: { clinical: "draft", psychometric: "draft", legal: "draft", simulationQa: "draft" },
    actors: edChestPainScenario.actors.map((actor) => ({
      ...actor,
      hiddenFacts: actor.role === "patient" ? [MARKERS.hiddenFact] : [],
    })),
    clinical: {
      history: [MARKERS.history],
      medications: [MARKERS.medications],
      allergies: [MARKERS.allergies],
      initialVitals: { heartRateBpm: 112 },
      examination: [MARKERS.examination],
      investigations: [MARKERS.investigations],
      diagnosis: [MARKERS.diagnosis],
    },
    reviewRubric: [
      ...edChestPainScenario.reviewRubric,
      // U6c: a manual "good performance" row (no automatic scoring tags).
      // Its marker must never reach a learner, but the full case keeps it.
      { rubricId: "canary_manual_row", label: MARKERS.rubricManual, requiredTraceTags: [] },
      // A tagged row keeps its marker in the learner view on purpose:
      // xr-runtime-state reads tagged rows for objective labels.
      {
        rubricId: "canary_tagged_row",
        label: TAGGED_RUBRIC_MARKER,
        requiredTraceTags: [edChestPainScenario.reviewRubric[0]?.requiredTraceTags[0] ?? "ecg_request"],
      },
    ],
  };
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

function compose(persistence: ApiPersistenceSink, allowDevDefaultIdentity = true) {
  return ApiApplication.create()
    .withContext(undefined, persistence, { auth: { allowDevDefaultIdentity } })
    .withCoreMiddleware()
    .withRoutes((app, ctx) => {
      registerAuthoringRoutes(app, ctx);
      registerAdminGraphqlRoutes(app, ctx);
    })
    .build().app;
}

function headersFor(role: "faculty" | "admin" | "learner") {
  return {
    "content-type": "application/json",
    authorization: `Bearer ${signAuthToken({
      identity:
        role === "learner"
          ? { subject: "learner_001", role, learnerId: "learner_001" }
          : { subject: `${role}_001`, role },
      secret: DEFAULT_DEV_AUTH_SECRET,
    })}`,
  };
}

async function saveCase(
  app: ReturnType<typeof compose>,
  scenario: Scenario,
  headers: Record<string, string> = { "content-type": "application/json" },
) {
  const response = await app.request(routeById("save-authored-scenario").path, {
    method: "POST",
    headers,
    body: JSON.stringify({ scenario }),
  });
  expect(response.status).toBe(201);
}

type ScenarioBody = { scenario?: Scenario & Record<string, unknown>; scenarios?: Array<Scenario & Record<string, unknown>> };

async function getSingle(
  app: ReturnType<typeof compose>,
  catalogPath: string,
  scenarioId: string,
  headers?: Record<string, string>,
) {
  const path = catalogPath.replace(":scenarioId", encodeURIComponent(scenarioId));
  const response = await app.request(path, headers ? { headers } : {});
  const text = await response.text();
  return { status: response.status, text, body: JSON.parse(text) as ScenarioBody };
}

async function getList(app: ReturnType<typeof compose>, path: string, headers?: Record<string, string>) {
  const response = await app.request(path, headers ? { headers } : {});
  const text = await response.text();
  return { status: response.status, text, body: JSON.parse(text) as ScenarioBody };
}

function expectNoSecrets(serialized: string) {
  for (const marker of Object.values(MARKERS)) {
    expect(serialized).not.toContain(marker);
  }
  expect(serialized).not.toContain('"clinical":{');
  expect(serialized).not.toContain('"heartRateBpm"');
}

function expectLearnerShape(scenario: Scenario & Record<string, unknown>) {
  expect("clinical" in scenario).toBe(false);
  for (const actor of scenario.actors as Array<Record<string, unknown>>) {
    expect("hiddenFacts" in actor).toBe(false);
  }
  // Kept on purpose: learner code reads TAGGED rubric rows, timed events and
  // trace lines (see header). Manual rows (empty tags) are left out (U6c).
  expect(scenario.reviewRubric.length).toBeGreaterThan(0);
  for (const row of scenario.reviewRubric as Array<{ requiredTraceTags: string[] }>) {
    expect(row.requiredTraceTags.length).toBeGreaterThan(0);
  }
  expect(JSON.stringify(scenario.reviewRubric)).toContain(TAGGED_RUBRIC_MARKER);
  expect(scenario.eventSchedule.length).toBeGreaterThan(0);
  expect(scenario.requiredTraceTags.length).toBeGreaterThan(0);
}

async function approveLatest(app: ReturnType<typeof compose>, scenarioId: string) {
  for (const reviewerRole of ["clinical", "psychometric", "legal", "simulationQa"] as const) {
    const current = await getSingle(app, CATALOG_GET, scenarioId, headersFor("faculty"));
    expect(current.status).toBe(200);
    const currentScenario = current.body.scenario as Scenario;
    const identity = authoredScenarioContentIdentity(currentScenario);
    const response = await app.request(GRAPHQL_PATH, {
      method: "POST",
      headers: headersFor("faculty"),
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
            comments: "Whole case read (U6b secrecy test).",
            evidenceRefs: [`authoredContentIdentity:${identity}`],
          },
        },
      }),
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { errors?: Array<{ message: string }> };
    expect(body.errors ?? []).toEqual([]);
  }
}

describe("the authored-scenario routes hide secrets from learners (U6b/U6c)", () => {
  it("the learner address serves the learner view in the list for every role and no token, versions 1 and 2; a draft-only single is refused not_approved", async () => {
    const app = compose(memorySink());
    await saveCase(app, caseVersion(1));
    await saveCase(app, caseVersion(2));

    for (const [label, headers] of [
      ["learner token", headersFor("learner")],
      ["faculty token", headersFor("faculty")],
      ["admin token", headersFor("admin")],
      ["no token", undefined],
    ] as const) {
      // U7: the learner SINGLE address serves only the newest APPROVED
      // version. Versions 1 and 2 here are both drafts, so there is nothing
      // approved to serve: 404 with reason not_approved, and no marker leaks
      // in the refusal body either.
      const single = await getSingle(app, LEGACY_GET, CASE_ID, headers);
      expect(single.status, label).toBe(404);
      expect(single.body, label).toMatchObject({ reason: "not_approved" });
      expectNoSecrets(single.text);

      const list = await getList(app, LEGACY_LIST, headers);
      expect(list.status, label).toBe(200);
      expectNoSecrets(list.text);
      const scenarios = list.body.scenarios ?? [];
      expect(scenarios.map((s) => s.version).sort(), label).toEqual([1, 2]);
      for (const item of scenarios) {
        expectLearnerShape(item);
        expect("chartInitialVitalsText" in item, label).toBe(false);
      }
    }
  });

  it("the learner single returns the newest approved version behind a newer draft; the admin single keeps the latest draft", async () => {
    const app = compose(memorySink());
    await saveCase(app, caseVersion(1));
    await approveLatest(app, CASE_ID);
    await saveCase(app, { ...caseVersion(2), title: "Newer draft behind the approved version" });

    const learner = await getSingle(app, LEGACY_GET, CASE_ID, headersFor("learner"));
    expect(learner.status).toBe(200);
    expectNoSecrets(learner.text);
    const learnerScenario = learner.body.scenario as Scenario & Record<string, unknown>;
    expect(learnerScenario.version).toBe(1);
    expect(learnerScenario.status).toBe("approved");
    expect(learnerScenario["chartInitialVitalsText"]).toBe("HR 112 bpm");
    expect(learner.text).not.toContain("Newer draft behind the approved version");

    const admin = await getSingle(app, CATALOG_GET, CASE_ID);
    expect(admin.status).toBe(200);
    const adminScenario = admin.body.scenario as Scenario & Record<string, unknown>;
    expect(adminScenario.version).toBe(2);
    expect(adminScenario.status).toBe("draft");
    expect(adminScenario.title).toBe("Newer draft behind the approved version");
    expect(admin.text).toContain(MARKERS.history);
  });

  it("the learner single for a missing id stays authored_scenario_not_found, distinct from not_approved", async () => {
    const app = compose(memorySink());
    const missing = await getSingle(app, LEGACY_GET, "u6b_missing_case_v1");
    expect(missing.status).toBe(404);
    expect(missing.body).toEqual({ error: "authored_scenario_not_found" });
  });

  it("a learner token cannot save a case on either address", async () => {
    const app = compose(memorySink());
    await saveCase(app, caseVersion(1));
    for (const path of [LEGACY_LIST, CATALOG_LIST]) {
      const response = await app.request(path, {
        method: "POST",
        headers: { ...headersFor("learner") },
        body: JSON.stringify({ scenario: { ...caseVersion(1), title: "Overwritten by a learner" } }),
      });
      expect(response.status, path).toBe(403);
    }
    const kept = await getSingle(app, CATALOG_GET, CASE_ID);
    expect(kept.text).not.toContain("Overwritten by a learner");
  });

  it("the admin address refuses a learner token with 403 on list and single", async () => {
    const app = compose(memorySink());
    await saveCase(app, caseVersion(1));

    const single = await getSingle(app, CATALOG_GET, CASE_ID, headersFor("learner"));
    expect(single.status).toBe(403);
    expectNoSecrets(single.text);
    expect(single.body).toEqual({ error: "forbidden", reason: "faculty_role_required" });

    const list = await getList(app, CATALOG_LIST, headersFor("learner"));
    expect(list.status).toBe(403);
    expectNoSecrets(list.text);
  });

  it("faculty and admin tokens, and no token (the local default identity), keep the full case on the admin address, list and single", async () => {
    const app = compose(memorySink());
    await saveCase(app, caseVersion(1));
    await saveCase(app, caseVersion(2));

    for (const [label, headers] of [
      ["faculty token", headersFor("faculty")],
      ["admin token", headersFor("admin")],
      ["no token", undefined],
    ] as const) {
      const single = await getSingle(app, CATALOG_GET, CASE_ID, headers);
      expect(single.status, label).toBe(200);
      expect(single.text).toContain(MARKERS.history);
      expect(single.text).toContain(MARKERS.hiddenFact);
      expect(single.text).toContain(MARKERS.rubricManual);
      const scenario = single.body.scenario as Scenario & Record<string, unknown>;
      expect(scenario.version, label).toBe(2);
      expect("clinical" in scenario, label).toBe(true);
      expect("chartInitialVitalsText" in scenario, label).toBe(false);

      const list = await getList(app, CATALOG_LIST, headers);
      expect(list.status, label).toBe(200);
      expect(list.text).toContain(MARKERS.allergies);
      expect(list.body.scenarios?.map((s) => s.version).sort(), label).toEqual([1, 2]);
    }
  });

  it("with the dev default identity disabled, a tokenless caller is refused and sees no marker", async () => {
    const app = compose(memorySink(), false);
    await saveCase(app, caseVersion(1), headersFor("faculty"));

    const single = await getSingle(app, CATALOG_GET, CASE_ID);
    expect(single.status).toBe(401);
    expect((await getSingle(app, LEGACY_GET, CASE_ID)).status).toBe(401);
    expectNoSecrets(single.text);
  });

  it("an approved case saved through the API serves ready chart text to learners; its draft twin serves none", async () => {
    const sink = memorySink();
    const app = compose(sink);
    await saveCase(app, caseVersion(1));
    await saveCase(app, caseVersion(2));
    await saveCase(app, caseVersion(1, DRAFT_TWIN_ID));
    await approveLatest(app, CASE_ID);

    const approved = await getSingle(app, LEGACY_GET, CASE_ID, headersFor("learner"));
    expect(approved.status).toBe(200);
    expectNoSecrets(approved.text);
    const approvedScenario = approved.body.scenario as Scenario & Record<string, unknown>;
    expect(approvedScenario.status).toBe("approved");
    expect(approvedScenario["chartInitialVitalsText"]).toBe("HR 112 bpm");
    expectLearnerShape(approvedScenario);

    // Rule by address (U6c): even a faculty token on the LEARNER address
    // gets the learner view (with its ready chart text), never the block.
    const approvedFacultyLegacy = await getSingle(app, LEGACY_GET, CASE_ID, headersFor("faculty"));
    expect(approvedFacultyLegacy.status).toBe(200);
    expectNoSecrets(approvedFacultyLegacy.text);
    const facultyLegacyScenario = approvedFacultyLegacy.body.scenario as Scenario & Record<string, unknown>;
    expect(facultyLegacyScenario["chartInitialVitalsText"]).toBe("HR 112 bpm");
    expect("clinical" in facultyLegacyScenario).toBe(false);

    // The ADMIN address with no token (local default identity counts, as on
    // every other admin route) gets the full approved case, no chart field.
    const approvedNoToken = await getSingle(app, CATALOG_GET, CASE_ID);
    expect(approvedNoToken.status).toBe(200);
    expect(approvedNoToken.text).toContain(MARKERS.history);
    const noTokenScenario = approvedNoToken.body.scenario as Scenario & Record<string, unknown>;
    expect("clinical" in noTokenScenario).toBe(true);
    expect("chartInitialVitalsText" in noTokenScenario).toBe(false);

    const approvedAdminLearner = await getSingle(app, CATALOG_GET, CASE_ID, headersFor("learner"));
    expect(approvedAdminLearner.status).toBe(403);
    expectNoSecrets(approvedAdminLearner.text);

    // U7: a draft-only case has no approved version for the learner single
    // address to serve — refused not_approved, with no markers in the body.
    const draft = await getSingle(app, LEGACY_GET, DRAFT_TWIN_ID, headersFor("learner"));
    expect(draft.status).toBe(404);
    expect(draft.body).toMatchObject({ reason: "not_approved" });
    expectNoSecrets(draft.text);
  });
});
