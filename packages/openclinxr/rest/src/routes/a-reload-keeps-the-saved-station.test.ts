import {
  ApiApplication,
  registerEncounterSessionRoutes,
  registerReviewRoutes,
  registerSessionRoutes,
} from "@openclinxr/rest";
import { createDefaultScenarioRuntime } from "@openclinxr/scenario-runtime";
import { describe, expect, it } from "vitest";

/** What the learner app sends: every step is allowed from the station's start on. */
const ANY_TIME = { startsAtSecond: 0, endsAtSecond: Number.MAX_SAFE_INTEGER };
const SCENARIO = "ed_chest_pain_priority_v1";

type Session = { stationRunId: string; phase: string };

function learner() {
  const app = ApiApplication.create()
    .withContext(createDefaultScenarioRuntime(), undefined, { auth: { allowDevDefaultIdentity: true } })
    .withCoreMiddleware()
    .withRoutes((routes, ctx) => {
      registerSessionRoutes(routes, ctx);
      registerEncounterSessionRoutes(routes, ctx);
      registerReviewRoutes(routes, ctx);
    })
    .build().app;
  const post = (path: string, body: unknown) =>
    app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return {
    open: async (input: { examRunId?: string; resumeExamRunId?: string; learnerId?: string; assembled?: boolean } = {}) => {
      const response = await post("/sessions", {
        learnerId: input.learnerId ?? "learner_1",
        consentAccepted: true,
        scenarioId: SCENARIO,
        resumeExamRunId: input.resumeExamRunId ?? input.examRunId,
        ...(input.examRunId === undefined || input.assembled === false
          ? {}
          : {
              assembledStation: {
                examRunId: input.examRunId,
                scenarioId: SCENARIO,
                stationOrder: 1,
                formTiming: { doorway: { startsAtSecond: 0, endsAtSecond: 60 }, encounter: ANY_TIME, note: ANY_TIME },
              },
            }),
      });
      return { status: response.status, ...((await response.json()) as Session) };
    },
    step: async (stationRunId: string, step: string, body: unknown) =>
      (await post(`/sessions/${stationRunId}/${step}`, body)).status,
    events: async (stationRunId: string) => {
      const response = await app.request(`/sessions/${stationRunId}/trace-events`);
      return ((await response.json()) as Array<{ eventType: string }>).map((event) => event.eventType);
    },
  };
}

describe("a reload keeps the station that was saved", () => {
  it("rejects conflicting runs before creating or resuming a station", async () => {
    const page = learner();
    const conflict = { examRunId: "exam_2", resumeExamRunId: "exam_1" };
    const mismatch = { status: 400, error: "exam_run_mismatch" };
    expect(await page.open(conflict)).toEqual(mismatch);

    const first = await page.open({ examRunId: "exam_1" });
    expect(first).toMatchObject({ status: 201, phase: "doorway" });
    expect(await page.step(first.stationRunId, "start-encounter", { atSecond: 0 })).toBe(200);
    expect(await page.open(conflict)).toEqual(mismatch);
    expect(await page.open({ examRunId: "exam_1" })).toMatchObject({
      status: 200, stationRunId: first.stationRunId, phase: "encounter",
    });
    expect(await page.open({ examRunId: "exam_1", resumeExamRunId: " exam_1" })).toMatchObject({
      status: 200, stationRunId: first.stationRunId,
    });
  });

  it("accepts a learner who starts at once and ends early, and keeps the note across reloads", async () => {
    const page = learner();
    const first = await page.open({ examRunId: "exam_1" });
    expect(first).toMatchObject({ status: 201, phase: "doorway" });
    expect(await page.step(first.stationRunId, "start-encounter", { atSecond: 0 })).toBe(200);
    expect(await page.open({ examRunId: "exam_1" })).toMatchObject({
      status: 200, stationRunId: first.stationRunId, phase: "encounter",
    });

    expect(await page.step(first.stationRunId, "end-encounter", { atSecond: 20 })).toBe(200);
    expect(await page.open({ examRunId: "exam_1" })).toMatchObject({ phase: "note" });
    expect(await page.step(first.stationRunId, "start-note", { atSecond: 30 })).toBe(200);
    expect(await page.step(first.stationRunId, "note", { atSecond: 30, text: "Chest pain." })).toBe(200);

    expect(await page.open({ examRunId: "exam_1" })).toMatchObject({ phase: "review" });
    expect(await page.events(first.stationRunId)).toEqual(expect.arrayContaining(["encounter.started", "note.submitted"]));
  });

  it.each([
    ["another exam", { examRunId: "exam_2" }],
    ["practice, which names no exam", {}],
  ])("starts afresh for %s", async (_name, again) => {
    const page = learner();
    const first = await page.open({ examRunId: "exam_1" });
    await page.step(first.stationRunId, "start-encounter", { atSecond: 0 });
    expect(await page.open(again)).toMatchObject({ status: 201, phase: "doorway" });
    if (!("examRunId" in again)) {
      expect(await page.open({ examRunId: "exam_1" }), "the exam no longer owns it").toMatchObject({ status: 201 });
    }
  });

  it("keeps a station that the server's exam does not have", async () => {
    const page = learner();
    const first = await page.open({ examRunId: "exam_1", assembled: false });
    await page.step(first.stationRunId, "start-encounter", { atSecond: 0 });
    expect(await page.open({ examRunId: "exam_1", assembled: false })).toMatchObject({ status: 200, phase: "encounter" });
  });

  it("never hands one learner another learner's session", async () => {
    const page = learner();
    const first = await page.open({ examRunId: "exam_1" });
    await page.step(first.stationRunId, "start-encounter", { atSecond: 0 });
    const other = await page.open({ examRunId: "exam_1", learnerId: "learner_2" });
    expect(other).toMatchObject({ status: 201, phase: "doorway" });
    expect(other.stationRunId).not.toBe(first.stationRunId);
  });
});
