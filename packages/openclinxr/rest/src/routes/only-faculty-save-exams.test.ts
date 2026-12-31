import { DEFAULT_DEV_AUTH_SECRET } from "@openclinxr/auth";
import { ApiApplication, type ApiPersistenceSink, registerExamCodeRoutes, registerExamRoutes } from "@openclinxr/rest";
import { describe, expect, it } from "vitest";
import { signAuthToken } from "../../test/test-auth-token.js";

const FORM_ID = "form_pilot_001";

function compose() {
  const saved: string[] = [];
  const persistence: ApiPersistenceSink = {
    saveExamForm: (form) => {
      saved.push(form.examFormId);
    },
    saveStationRunQueueSnapshot: (snapshot) => {
      saved.push(snapshot.snapshotId);
    },
  };
  const app = ApiApplication.create()
    .withContext(undefined, persistence)
    .withCoreMiddleware()
    .withRoutes((routes, ctx) => {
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
  return { saved, post };
}

const secret = DEFAULT_DEV_AUTH_SECRET;
const learner = signAuthToken({ identity: { subject: "learner_a", role: "learner", learnerId: "learner_a" }, secret });
const faculty = signAuthToken({ identity: { subject: "faculty_1", role: "faculty" }, secret });
const SNAPSHOTS = "/exam-blueprints/step2cs-seed/station-run-queue/snapshots";

describe("saving an exam is for faculty", () => {
  it.each(["/exam-forms", SNAPSHOTS])("refuses a learner on %s and stores nothing", async (path) => {
    const { saved, post } = compose();
    const response = await post(path, { examFormId: FORM_ID, stationCount: 1 }, learner);
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "forbidden", reason: "faculty_role_required" });
    expect(saved).toEqual([]);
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
