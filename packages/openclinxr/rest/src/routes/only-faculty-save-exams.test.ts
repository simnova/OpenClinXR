import { DEFAULT_DEV_AUTH_SECRET } from "@openclinxr/auth";
import { ApiApplication, type ApiPersistenceSink, registerAdminGraphqlRoutes, registerExamCodeRoutes, registerExamRoutes } from "@openclinxr/rest";
import { clinicKneePainScenario } from "@openclinxr/scenario-fixtures";
import { edChestPainScenario } from "@openclinxr/scenario-fixtures/ed-chest-pain";
import type { Scenario } from "@openclinxr/shared-schemas";
import { describe, expect, it, vi } from "vitest";
import { signAuthToken } from "../../test/test-auth-token.js";

const FORM_ID = "form_pilot_001";

function compose(authored: Scenario[] = []) {
  const saved: string[] = [];
  const forms: Parameters<NonNullable<ApiPersistenceSink["saveExamForm"]>>[0][] = [];
  const listAuthoredScenarios = vi.fn(() => authored);
  let stored: (typeof forms)[number] | undefined;
  const persistence: ApiPersistenceSink = {
    listAuthoredScenarios,
    getExamForm: id => stored?.examFormId === id ? stored : undefined,
    saveExamForm: (form) => {
      stored = form;
      saved.push(form.examFormId);
      forms.push(form);
    },
    saveStationRunQueueSnapshot: (snapshot) => {
      saved.push(snapshot.snapshotId);
    },
  };
  const app = ApiApplication.create()
    .withContext(undefined, persistence)
    .withCoreMiddleware()
    .withRoutes((routes, ctx) => {
      registerAdminGraphqlRoutes(routes, ctx);
      registerExamCodeRoutes(routes, ctx);
      registerExamRoutes(routes, ctx);
    })
    .build();
  const post = (path: string, body: unknown, token?: string) =>
    app.app.request(path, {
      method: "POST",
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    });
  return { saved, forms, post, listAuthoredScenarios };
}

const secret = DEFAULT_DEV_AUTH_SECRET;
const learner = signAuthToken({ identity: { subject: "learner_a", role: "learner", learnerId: "learner_a" }, secret });
const faculty = signAuthToken({ identity: { subject: "faculty_1", role: "faculty" }, secret });
const SNAPSHOTS = "/exam-blueprints/step2cs-seed/station-run-queue/snapshots";

describe("saving an exam is for faculty", () => {
  it.each([null, 42, false, {}, [], "", "  \t\n"].map((examFormId) => ({ examFormId })))(
    "rejects $examFormId before reading the pool or saving",
    async (body) => {
      const { saved, post, listAuthoredScenarios } = compose();
      const response = await post("/exam-forms", body, faculty);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "invalid_exam_form_id" });
      expect(listAuthoredScenarios).not.toHaveBeenCalled();
      expect(saved).toEqual([]);
    },
  );

  it.each([null, [], 5, "text"].map((body) => ({ body })))("refuses the body $body and leaves the pilot exam alone", async ({ body }) => {
    const { saved, post } = compose();
    const response = await post("/exam-forms", body, faculty);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid_body" });
    expect(saved).toEqual([]);
  });

  const pilot = { doorwaySeconds: 1, encounterSeconds: 2, noteSeconds: 1 };
  it.each([null, {}, { ...pilot, doorwaySeconds: 0 }, { ...pilot, doorwaySeconds: -1 }, { ...pilot, encounterSeconds: 1.5 }, { ...pilot, noteSeconds: "3" }])(
    "rejects invalid station timing %j before saving",
    async (timing) => {
      const { saved, post, listAuthoredScenarios } = compose();
      const response = await post("/exam-forms", { timing }, faculty);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "invalid_exam_timing" });
      expect(listAuthoredScenarios).not.toHaveBeenCalled();
      expect(saved).toEqual([]);
    },
  );

  it("returns the same compiled schedule saved for faculty", async () => {
    const scenarioIds = ["case_d_v1", "case_c_v1", "case_b_v1", "case_a_v1"];
    const { post, forms } = compose(scenarioIds.map(scenarioId => ({ ...edChestPainScenario, scenarioId })));
    const response = await post("/exam-forms", { scenarioIds, timing: pilot }, faculty);
    expect(response.status).toBe(201);
    const form = await response.json() as (typeof forms)[number];
    expect(form).toMatchObject({
      timingPlan: { breakCheckpoints: [{ afterStationOrder: 3, atSecond: 12 }], totalStationTimeSeconds: 16 },
    });
    expect(form.timingPlan).toEqual(forms[0]?.timingPlan);
  });

  it("keeps the order faculty chose, and refuses a draft or a repeated case", async () => {
    const copy = (scenarioId: string, status: Scenario["status"]): Scenario => ({ ...edChestPainScenario, scenarioId, status });
    const { post, saved } = compose([copy("case_a_v1", "approved"), copy("case_b_v1", "approved"), copy("case_c_v1", "draft")]);
    for (const scenarioIds of [["case_a_v1", "case_c_v1"], [clinicKneePainScenario.scenarioId], ["case_a_v1", "case_a_v1"]]) {
      expect((await post("/exam-forms", { scenarioIds }, faculty)).status).toBe(400);
    }
    expect(saved).toEqual([]);
    for (const scenarioIds of [["case_b_v1", "case_a_v1"], ["case_a_v1", "case_b_v1"]]) {
      const form = (await (await post("/exam-forms", { scenarioIds }, faculty)).json()) as { stationRefs: { scenarioId: string }[] };
      expect(form.stationRefs.map((station) => station.scenarioId)).toEqual(scenarioIds);
    }
  });

  it("reads the selected approved case back only for faculty", async () => {
    const { post } = compose();
    const scenarioIds = ["ed_chest_pain_priority_v1"];
    expect((await post("/exam-forms", { scenarioIds, stationCount: 2 }, faculty)).status).toBe(400);
    const saved = await post("/exam-forms", { examFormId: FORM_ID, scenarioIds }, faculty);
    expect(saved.status).toBe(201);
    const query = { query: `{ examForm(examFormId: "${FORM_ID}") { stationRefs { scenarioId } } }` };
    expect(await (await post("/admin/graphql", query, faculty)).json()).toEqual({
      data: { examForm: { stationRefs: scenarioIds.map(scenarioId => ({ scenarioId })) } },
    });
    expect(await (await post("/admin/graphql", query, learner)).json()).toEqual({ data: { examForm: null } });
  });

  it.each([[], ["missing"], [" "], ["duplicate", "duplicate"], [7]].map(scenarioIds => ({ scenarioIds })))(
    "never substitutes a fixture or saves an invalid selection $scenarioIds", async body => {
      const { post, saved } = compose();
      expect((await post("/exam-forms", body, faculty)).status).toBe(400);
      expect(saved).toEqual([]);
    },
  );

  it("saves the station timing faculty chose", async () => {
    const { forms, post } = compose();
    expect((await post("/exam-forms", { timing: pilot }, faculty)).status).toBe(201);
    expect(forms).toEqual([expect.objectContaining({ blueprint: expect.objectContaining({ timing: expect.objectContaining(pilot) }) })]);
  });

  it("refuses a learner, whatever the form ID", async () => {
    const { saved, post } = compose();
    expect((await post("/exam-forms", { examFormId: null }, learner)).status).toBe(403);
    expect(saved).toEqual([]);
  });

  it.each([
    [{}, "form_openclinxr_pilot_001"],
    [{ examFormId: " custom " }, "custom"],
  ] as const)("saves exactly once for %j", async (body, examFormId) => {
    const { saved, post } = compose();
    const response = await post("/exam-forms", body, faculty);
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ examFormId });
    expect(saved).toEqual([examFormId]);
  });

  it.each(["/exam-forms", SNAPSHOTS])("refuses a learner on %s and stores nothing", async (path) => {
    const { saved, post } = compose();
    const response = await post(path, { examFormId: FORM_ID, stationCount: 1 }, learner);
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "forbidden", reason: "faculty_role_required" });
    expect(saved).toEqual([]);
  });

  it("never saves an exam with no stations when the count is less than one", async () => {
    const { post } = compose();
    const response = await post("/exam-forms", { examFormId: FORM_ID, stationCount: 0.5 }, faculty);
    const usual = await post("/exam-forms", { examFormId: FORM_ID }, faculty);
    const form = (await response.json()) as { coverage: { stationCount: { required: number } } };
    expect(form.coverage.stationCount.required).toBeGreaterThan(0);
    expect(form).toEqual(await usual.json());
  });

  it("refuses a learner signed in with a code for that same exam", async () => {
    const { saved, post } = compose();
    const made = await post("/exam-codes", { examFormId: FORM_ID, learnerLabel: "Learner A" }, faculty);
    const { code } = (await made.json()) as { code: string };
    const { accessToken } = (await (await post("/exam-codes/sign-in", { code })).json()) as { accessToken: string };
    expect(accessToken).toEqual(expect.any(String));
    expect((await post("/exam-forms", { examFormId: FORM_ID, stationCount: 1 }, accessToken)).status).toBe(403);
    expect(saved).toEqual([]);
  });

  it.each(["/exam-forms", SNAPSHOTS])("lets faculty, and a local developer without a token, save on %s", async (path) => {
    const { saved, post } = compose();
    expect((await post(path, { examFormId: FORM_ID }, faculty)).status).toBe(201);
    expect((await post(path, { examFormId: FORM_ID })).status).toBe(201);
    expect(saved).toHaveLength(2);
  });
});
