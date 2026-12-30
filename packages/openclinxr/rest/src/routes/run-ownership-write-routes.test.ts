import { DEFAULT_DEV_AUTH_SECRET } from "@openclinxr/auth";
import { createDefaultScenarioRuntime } from "@openclinxr/scenario-runtime";
import { createTelemetryRecorder } from "@openclinxr/telemetry";
import { describe, expect, it } from "vitest";
import { ApiApplication, type ApiPersistenceSink } from "@openclinxr/rest";
import { registerEncounterSessionRoutes, registerReviewRoutes, registerSessionRoutes } from "@openclinxr/rest";
import { signAuthToken } from "../../test/test-auth-token.js";

type Headers = Record<string, string>;

function authHeader(identity: { subject: string; role: "learner" | "faculty" | "admin"; learnerId?: string }): Headers {
  return { authorization: `Bearer ${signAuthToken({ identity, secret: DEFAULT_DEV_AUTH_SECRET })}` };
}

const learnerA = authHeader({ subject: "learner_a", role: "learner", learnerId: "learner_a" });
const learnerB = authHeader({ subject: "learner_b", role: "learner", learnerId: "learner_b" });
const faculty = authHeader({ subject: "faculty_1", role: "faculty" });

function compose() {
  let traceSaves = 0;
  const persistence: ApiPersistenceSink = {
    saveTraceEvents: () => { traceSaves += 1; },
  };
  const telemetry = createTelemetryRecorder();
  const built = ApiApplication.create()
    .withContext(createDefaultScenarioRuntime(), persistence, { auth: { allowDevDefaultIdentity: true }, telemetry })
    .withCoreMiddleware()
    .withRoutes((app, ctx) => {
      registerSessionRoutes(app, ctx);
      registerEncounterSessionRoutes(app, ctx);
      registerReviewRoutes(app, ctx);
    })
    .build();
  return { app: built.app, telemetry, traceSaves: () => traceSaves };
}

type App = ReturnType<typeof compose>["app"];

async function call(app: App, path: string, headers: Headers, body?: unknown): Promise<Response> {
  return app.request(path, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json", ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function startAs(app: App, headers: Headers, learnerId: string, scenarioId?: string): Promise<string> {
  const response = await call(app, "/sessions", headers, { learnerId, consentAccepted: true, ...(scenarioId ? { scenarioId } : {}) });
  expect(response.status).toBe(201);
  return ((await response.json()) as { stationRunId: string }).stationRunId;
}

describe("station run write ownership", () => {
  it("refuses another learner on every mutating station route and leaves the trace untouched", async () => {
    const { app, telemetry, traceSaves } = compose();
    const stationRunId = await startAs(app, learnerA, "learner_a");
    const encounterStart = await call(app, `/sessions/${stationRunId}/start-encounter`, learnerA, { atSecond: 60 });
    expect(encounterStart.status).toBe(200);

    const writes: Array<{ route: string; path: string; body?: unknown }> = [
      { route: "start-encounter", path: `/sessions/${stationRunId}/start-encounter`, body: { atSecond: 61 } },
      { route: "append-trace-event", path: `/sessions/${stationRunId}/events`, body: { eventType: "learner.action", atSecond: 70, tag: "ecg_request", actorId: "patient_robert_hayes_v1" } },
      { route: "record-clinical-action", path: `/sessions/${stationRunId}/clinical-actions`, body: { atSecond: 80, actorId: "nurse_maria_alvarez_v1", traceTag: "ecg_request", actionType: "order_requested", label: "Obtain 12-lead ECG" } },
      { route: "actor-interaction-route", path: `/sessions/${stationRunId}/actor-interaction-route`, body: { learnerUtterance: "Nurse, can you repeat the blood pressure?", atSecond: 90 } },
      { route: "actor-response", path: `/sessions/${stationRunId}/actor-response`, body: { actorId: "patient_robert_hayes_v1", learnerUtterance: "What symptoms are you having?", atSecond: 100 } },
      { route: "actor-movements", path: `/sessions/${stationRunId}/actor-movements/mv_nope` },
      { route: "voice-synthesis", path: `/sessions/${stationRunId}/voice-synthesis`, body: { actorId: "patient_robert_hayes_v1", voiceId: "mock-robert-hayes", text: "Hello", atSecond: 110 } },
      { route: "end-encounter", path: `/sessions/${stationRunId}/end-encounter`, body: { atSecond: 960 } },
      { route: "start-note", path: `/sessions/${stationRunId}/start-note`, body: { atSecond: 960 } },
      { route: "submit-note", path: `/sessions/${stationRunId}/note`, body: { atSecond: 1260, text: "Concern for ACS. ECG requested." } },
    ];

    const traceBefore = await (await call(app, `/sessions/${stationRunId}/trace-events`, learnerA)).json();
    const countersBefore = telemetry.counters();
    const savesBefore = traceSaves();

    const refused: Array<[string, number, unknown]> = [];
    for (const write of writes) {
      const response = await call(app, write.path, learnerB, write.body);
      refused.push([write.route, response.status, await response.json()]);
    }
    expect(refused).toEqual(writes.map((write) => [write.route, 403, { error: "forbidden", reason: "run_ownership_required" }]));

    expect(await (await call(app, `/sessions/${stationRunId}/trace-events`, learnerA)).json()).toEqual(traceBefore);
    expect(traceSaves()).toBe(savesBefore);
    expect(telemetry.counters()).toEqual(countersBefore);

    const ownerStatuses: Array<[string, number]> = [];
    for (const write of writes.slice(1, 5)) {
      ownerStatuses.push([write.route, (await call(app, write.path, learnerA, write.body)).status]);
    }
    expect(ownerStatuses).toEqual([
      ["append-trace-event", 201],
      ["record-clinical-action", 201],
      ["actor-interaction-route", 201],
      ["actor-response", 201],
    ]);
    const voice = writes.find((write) => write.route === "voice-synthesis");
    expect(voice).toBeDefined();
    expect((await call(app, voice!.path, learnerA, voice!.body)).status).toBe(201);
    expect((await call(app, `/sessions/${stationRunId}/end-encounter`, learnerA, { atSecond: 960 })).status).toBe(200);
    expect((await call(app, `/sessions/${stationRunId}/start-note`, learnerA, { atSecond: 960 })).status).toBe(200);
    expect((await call(app, `/sessions/${stationRunId}/note`, learnerA, { atSecond: 1260, text: "Concern for ACS. ECG requested." })).status).toBe(200);
    expect((await call(app, `/sessions/${stationRunId}/actor-movements/mv_nope`, learnerA)).status).toBe(404);

    const facultyEvent = await call(app, `/sessions/${stationRunId}/events`, faculty, { eventType: "learner.action", atSecond: 1300, tag: "ecg_request" });
    expect(facultyEvent.status).toBe(201);
    const defaultEvent = await call(app, `/sessions/${stationRunId}/events`, {}, { eventType: "learner.action", atSecond: 1301, tag: "ecg_request" });
    expect(defaultEvent.status).toBe(201);
    expect((await call(app, `/sessions/${stationRunId}/actor-movements/mv_nope`, faculty)).status).toBe(404);

    const unknownRunId = "run_ed_chest_pain_priority_v1_nobody";
    const unknownEncounter = await call(app, `/sessions/${unknownRunId}/start-encounter`, faculty, { atSecond: 60 });
    expect(unknownEncounter.status).toBe(404);
    expect(await unknownEncounter.json()).toEqual({ error: "session_not_found" });
    const unknownEvent = await call(app, `/sessions/${unknownRunId}/events`, faculty, { eventType: "learner.action", atSecond: 60 });
    expect(unknownEvent.status).toBe(404);
    expect(await unknownEvent.json()).toEqual({ error: "session_not_found" });
  });

  it("lets the same learner start a session again with the same run id", async () => {
    const { app } = compose();
    const first = await startAs(app, learnerA, "learner_a", "ed_chest_pain_priority_v1");
    const second = await startAs(app, learnerA, "learner_a", "ed_chest_pain_priority_v1");
    expect(second).toBe(first);
    const other = await startAs(app, learnerB, "learner_a", "ed_chest_pain_priority_v1");
    expect(other).not.toBe(first);
    expect(other).toContain("_learner_b");
  });
});
