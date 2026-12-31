import { DEFAULT_DEV_AUTH_SECRET } from "@openclinxr/auth";
import { signAuthToken } from "../../test/test-auth-token.js";
import type { ExamForm, ExamTimingPlan } from "@openclinxr/exam-assembly";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApiAppContext } from "@openclinxr/rest";
import { ApiApplication } from "@openclinxr/rest";
import type { ApiPersistenceSink } from "@openclinxr/rest";
import type { ApiAssembledExamRunRecord } from "@openclinxr/rest";
import { assembledExamRunNotEvidenceFor } from "@rest-lib/exam-assembly";
import { ASSEMBLED_EXAM_RUNS_PATH } from "@rest-lib/exam-assembly";
import { registerAssembledExamRunRoutes, registerSessionRoutes } from "@openclinxr/rest";

const EXAM_RUN_ID = "exam_run_learner_phase_001";
const LEARNER_ID = "learner_phase_001";
const OTHER_LEARNER_ID = "learner_other_001";
const FORM_ID = "form_pilot_001";
const BLUEPRINT_ID = "blueprint_pilot_v1";
const SCENARIO_A = "ed_chest_pain_priority_v1";
const SCENARIO_B = "peds_asthma_parent_anxiety_v1";

function coverage(ok = true): ExamForm["coverage"] {
  return {
    requiredTraceTags: [],
    coveredTraceTags: [],
    missingTraceTags: [],
    requiredEnvironmentIds: [],
    coveredEnvironmentIds: [],
    missingEnvironmentIds: [],
    requiredSafetyCriticalTraceTags: [],
    coveredSafetyCriticalTraceTags: [],
    missingSafetyCriticalTraceTags: [],
    stationCount: { required: 2, actual: ok ? 2 : 1, ok },
  };
}

function form(overrides: Partial<ExamForm> = {}): ExamForm {
  return {
    examFormId: FORM_ID,
    blueprintId: BLUEPRINT_ID,
    title: "Two-station assembled exam",
    stationRefs: [
      { order: 1, scenarioId: SCENARIO_A, scenarioVersion: 1, title: "ED chest pain" },
      { order: 2, scenarioId: SCENARIO_B, scenarioVersion: 1, title: "Peds asthma" },
    ],
    coverage: coverage(),
    assemblyIssues: [],
    status: "ready_for_review",
    ...overrides,
  };
}

function windowAt(startsAtSecond: number, durationSeconds: number) {
  return {
    startsAtSecond,
    endsAtSecond: startsAtSecond + durationSeconds,
    durationSeconds,
  };
}

function timingPlan(): ExamTimingPlan {
  return {
    blueprintId: BLUEPRINT_ID,
    stationWindows: [
      {
        stationOrder: 1,
        slotId: "slot_a",
        label: "station 1",
        doorway: windowAt(0, 60),
        encounter: windowAt(60, 900),
        note: windowAt(960, 300),
      },
      {
        stationOrder: 2,
        slotId: "slot_b",
        label: "station 2",
        doorway: windowAt(1260, 60),
        encounter: windowAt(1320, 900),
        note: windowAt(2220, 300),
      },
    ],
    breakCheckpoints: [],
    breakWindows: [],
    totalStationTimeSeconds: 2520,
    totalBreakTimeSeconds: 0,
    totalFormTimeSeconds: 2520,
  };
}

function memorySink(): ApiPersistenceSink & { runs: Map<string, ApiAssembledExamRunRecord> } {
  const runs = new Map<string, ApiAssembledExamRunRecord>();
  return {
    runs,
    saveAssembledExamRun(examRunId, record) {
      runs.set(examRunId, structuredClone(record));
    },
    getAssembledExamRun(examRunId) {
      const stored = runs.get(examRunId);
      return stored ? structuredClone(stored) : undefined;
    },
  };
}

function compose(persistence: ApiPersistenceSink = memorySink()) {
  return ApiApplication.create()
    .withContext(undefined, persistence)
    .withCoreMiddleware()
    .withRoutes(registerAssembledExamRunRoutes)
    .build();
}

function composeWithSessions(persistence: ApiPersistenceSink = memorySink()) {
  return ApiApplication.create()
    .withContext(undefined, persistence)
    .withCoreMiddleware()
    .withRoutes((app, ctx) => {
      registerAssembledExamRunRoutes(app, ctx);
      registerSessionRoutes(app, ctx);
    })
    .build();
}

function authHeader(identity: { subject: string; role: "learner" | "faculty" | "admin"; learnerId?: string }): Record<string, string> {
  return {
    authorization: `Bearer ${signAuthToken({ identity, secret: DEFAULT_DEV_AUTH_SECRET })}`,
  };
}

function learnerAuth(learnerId = LEARNER_ID): Record<string, string> {
  return authHeader({ subject: learnerId, role: "learner", learnerId });
}

async function json(response: Response): Promise<Record<string, unknown>> {
  return await response.json() as Record<string, unknown>;
}

function startBody(overrides: Record<string, unknown> = {}) {
  return {
    learnerId: LEARNER_ID,
    consentAccepted: true,
    examRunId: EXAM_RUN_ID,
    examForm: form(),
    timingPlan: timingPlan(),
    ...overrides,
  };
}

describe("assembled-exam run API", () => {
  it("starts from an approved form, persists first, and returns the current station contract", async () => {
    const sink = memorySink();
    const composed = compose(sink);
    const created = await composed.app.request(ASSEMBLED_EXAM_RUNS_PATH, {
      method: "POST",
      headers: { "content-type": "application/json", ...learnerAuth() },
      body: JSON.stringify(startBody()),
    });
    const body = await json(created);
    expect(created.status).toBe(201);
    expect(sink.runs.has(EXAM_RUN_ID)).toBe(true);
    expect(body["examRunId"]).toBe(EXAM_RUN_ID);
    expect(body["stationRunId"]).toBe(`${EXAM_RUN_ID}:station:1`);
    expect(body["action"]).toBe("resume_station");
    expect(body["examEquivalenceGate"]).toBe(false);
    expect(body["claimBoundary"]).toBe("assembled_exam_resume_not_exam_equivalence");
    expect(body["orderedStations"]).toEqual([
      {
        stationOrder: 1,
        slotId: "slot_a",
        stationRunId: `${EXAM_RUN_ID}:station:1`,
        scenarioId: SCENARIO_A,
        scenarioVersion: 1,
      },
      {
        stationOrder: 2,
        slotId: "slot_b",
        stationRunId: `${EXAM_RUN_ID}:station:2`,
        scenarioId: SCENARIO_B,
        scenarioVersion: 1,
      },
    ]);
    expect(body["admittedPhaseEvents"]).toEqual([]);
    const currentStation = body["currentStation"] as { stationOrder: number; scenarioId: string; assembledStation: unknown };
    expect(currentStation.stationOrder).toBe(1);
    expect(currentStation.scenarioId).toBe(SCENARIO_A);
    expect(currentStation.assembledStation).toEqual({
      examRunId: EXAM_RUN_ID,
      scenarioId: SCENARIO_A,
      stationOrder: 1,
      formTiming: {
        doorway: { startsAtSecond: 0, endsAtSecond: 60 },
        encounter: { startsAtSecond: 60, endsAtSecond: 960 },
        note: { startsAtSecond: 960, endsAtSecond: 1260 },
      },
    });
  });

  it("resumes the same aggregate after a process restart", async () => {
    const sink = memorySink();
    const first = compose(sink);
    const started = await first.app.request(ASSEMBLED_EXAM_RUNS_PATH, {
      method: "POST",
      headers: { "content-type": "application/json", ...learnerAuth() },
      body: JSON.stringify(startBody()),
    });
    expect(started.status).toBe(201);
    const admitted = await first.app.request(`/exam-runs/${EXAM_RUN_ID}/phase-events`, {
      method: "POST",
      headers: { "content-type": "application/json", ...learnerAuth() },
      body: JSON.stringify({
        learnerId: LEARNER_ID,
        stationRunId: `${EXAM_RUN_ID}:station:1`,
        sequence: 0,
        eventType: "encounter.started",
        scenarioId: SCENARIO_A,
        stationOrder: 1,
        atSecond: 60,
        formAtSecond: 60,
        durableEventRef: `durable://station-runs/${EXAM_RUN_ID}:station:1/events/0`,
      }),
    });
    expect(admitted.status).toBe(201);
    const admittedContract = await json(admitted);
    const admittedEvents = admittedContract["admittedPhaseEvents"] as Array<{ recordedAtIso: string }>;
    const recordedAtIso = admittedEvents[0]?.recordedAtIso;
    expect(Number.isFinite(Date.parse(recordedAtIso ?? ""))).toBe(true);

    const restarted = compose(sink);
    restarted.context.assembledExamRuns.clear();
    restarted.context.examRunOwners.clear();
    const resumed = await restarted.app.request(`/exam-runs/${EXAM_RUN_ID}`, {
      headers: learnerAuth(),
    });
    const body = await json(resumed);
    expect(resumed.status).toBe(200);
    expect(body["examRunId"]).toBe(EXAM_RUN_ID);
    expect(body["stationRunId"]).toBe(`${EXAM_RUN_ID}:station:1`);
    const currentStation = body["currentStation"] as { lifecycle: { lastAdmittedEventType: string } };
    expect(currentStation.lifecycle.lastAdmittedEventType).toBe("encounter.started");
    expect(body["orderedStations"]).toHaveLength(2);
    expect(body["admittedPhaseEvents"]).toEqual([
      expect.objectContaining({
        stationRunId: `${EXAM_RUN_ID}:station:1`,
        eventType: "encounter.started",
        sequence: 0,
        formAtSecond: 60,
        recordedAtIso,
      }),
    ]);
  });

  it("rejects learner, form, station-order, sequence, and durable-reference mismatches", async () => {
    const sink = memorySink();
    const composed = compose(sink);
    const started = await composed.app.request(ASSEMBLED_EXAM_RUNS_PATH, {
      method: "POST",
      headers: { "content-type": "application/json", ...learnerAuth() },
      body: JSON.stringify(startBody()),
    });
    expect(started.status).toBe(201);

    const learner = await composed.app.request(ASSEMBLED_EXAM_RUNS_PATH, {
      method: "POST",
      headers: { "content-type": "application/json", ...learnerAuth(OTHER_LEARNER_ID) },
      body: JSON.stringify(startBody({ learnerId: OTHER_LEARNER_ID })),
    });
    expect(learner.status).toBe(409);
    expect((await json(learner))["reason"]).toBe("learner_mismatch");

    const formMismatch = await composed.app.request(ASSEMBLED_EXAM_RUNS_PATH, {
      method: "POST",
      headers: { "content-type": "application/json", ...learnerAuth() },
      body: JSON.stringify(startBody({
        examForm: form({ examFormId: "form_other" }),
      })),
    });
    expect(formMismatch.status).toBe(409);
    expect((await json(formMismatch))["reason"]).toBe("form_mismatch");

    const stationOrder = await composed.app.request(`/exam-runs/${EXAM_RUN_ID}/phase-events`, {
      method: "POST",
      headers: { "content-type": "application/json", ...learnerAuth() },
      body: JSON.stringify({
        learnerId: LEARNER_ID,
        stationRunId: `${EXAM_RUN_ID}:station:2`,
        sequence: 0,
        eventType: "encounter.started",
        scenarioId: SCENARIO_B,
        stationOrder: 2,
        atSecond: 60,
        formAtSecond: 60,
      }),
    });
    expect(stationOrder.status).toBe(409);
    expect((await json(stationOrder))["reason"]).toBe("station_order_mismatch");

    const sequence = await composed.app.request(`/exam-runs/${EXAM_RUN_ID}/phase-events`, {
      method: "POST",
      headers: { "content-type": "application/json", ...learnerAuth() },
      body: JSON.stringify({
        learnerId: LEARNER_ID,
        stationRunId: `${EXAM_RUN_ID}:station:1`,
        sequence: 1,
        eventType: "encounter.started",
        scenarioId: SCENARIO_A,
        stationOrder: 1,
        atSecond: 60,
        formAtSecond: 60,
      }),
    });
    expect(sequence.status).toBe(409);
    expect((await json(sequence))["reason"]).toBe("sequence_mismatch");

    const durableRef = await composed.app.request(`/exam-runs/${EXAM_RUN_ID}/phase-events`, {
      method: "POST",
      headers: { "content-type": "application/json", ...learnerAuth() },
      body: JSON.stringify({
        learnerId: LEARNER_ID,
        stationRunId: `${EXAM_RUN_ID}:station:1`,
        sequence: 0,
        eventType: "encounter.started",
        scenarioId: SCENARIO_A,
        stationOrder: 1,
        atSecond: 60,
        formAtSecond: 60,
        durableEventRef: "durable://station-runs/other/events/0",
      }),
    });
    expect(durableRef.status).toBe(400);
    expect((await json(durableRef))["reason"]).toBe("durable_reference_mismatch");
  });

  it("rejects a same-sequence retry whose payload is not an exact match", async () => {
    const sink = memorySink();
    const composed = compose(sink);
    const started = await composed.app.request(ASSEMBLED_EXAM_RUNS_PATH, {
      method: "POST",
      headers: { "content-type": "application/json", ...learnerAuth() },
      body: JSON.stringify(startBody()),
    });
    expect(started.status).toBe(201);
    const stationRunId = `${EXAM_RUN_ID}:station:1`;
    const durableEventRef = `durable://station-runs/${stationRunId}/events/0`;
    const admittedBody = {
      learnerId: LEARNER_ID,
      stationRunId,
      sequence: 0,
      eventType: "encounter.started",
      scenarioId: SCENARIO_A,
      stationOrder: 1,
      atSecond: 60,
      formAtSecond: 60,
      source: "system",
      durableEventRef,
    };
    const admitted = await composed.app.request(`/exam-runs/${EXAM_RUN_ID}/phase-events`, {
      method: "POST",
      headers: { "content-type": "application/json", ...learnerAuth() },
      body: JSON.stringify(admittedBody),
    });
    expect(admitted.status).toBe(201);
    const exactRetry = await composed.app.request(`/exam-runs/${EXAM_RUN_ID}/phase-events`, {
      method: "POST",
      headers: { "content-type": "application/json", ...learnerAuth() },
      body: JSON.stringify(admittedBody),
    });
    expect(exactRetry.status).toBe(201);
    const storedBefore = structuredClone(sink.runs.get(EXAM_RUN_ID));
    expect(storedBefore?.admittedPhaseEvents).toHaveLength(1);

    const mutated = await composed.app.request(`/exam-runs/${EXAM_RUN_ID}/phase-events`, {
      method: "POST",
      headers: { "content-type": "application/json", ...learnerAuth() },
      body: JSON.stringify({
        ...admittedBody,
        atSecond: 90,
        formAtSecond: 90,
        source: "learner",
      }),
    });
    expect(mutated.status).toBe(409);
    expect((await json(mutated))["reason"]).toBe("sequence_mismatch");
    expect(sink.runs.get(EXAM_RUN_ID)).toEqual(storedBefore);
    expect(sink.runs.get(EXAM_RUN_ID)?.admittedPhaseEvents[0]?.atSecond).toBe(60);
    expect(sink.runs.get(EXAM_RUN_ID)?.admittedPhaseEvents[0]?.source).toBe("system");
  });

  it("does not acknowledge a mutation when durable save fails", async () => {
    const sink: ApiPersistenceSink = {
      saveAssembledExamRun: () => {
        throw new Error("mongo unavailable");
      },
    };
    const composed = compose(sink);
    const created = await composed.app.request(ASSEMBLED_EXAM_RUNS_PATH, {
      method: "POST",
      headers: { "content-type": "application/json", ...learnerAuth() },
      body: JSON.stringify(startBody()),
    });
    expect(created.status).toBe(503);
    expect(composed.context.assembledExamRuns.size).toBe(0);
    expect((await json(created))["notEvidenceFor"]).toEqual([...assembledExamRunNotEvidenceFor]);
  });

  it("leaves standalone single-station sessions working", async () => {
    const composed = composeWithSessions();
    const session = await composed.app.request("/sessions", {
      method: "POST",
      headers: { "content-type": "application/json", ...learnerAuth() },
      body: JSON.stringify({ learnerId: LEARNER_ID, consentAccepted: true }),
    });
    const body = await json(session);
    expect(session.status).toBe(201);
    expect(typeof body["stationRunId"]).toBe("string");
    expect(body["examRunId"]).toBeUndefined();
  });

  async function admitStation(
    app: ReturnType<typeof compose>["app"],
    stationOrder: 1 | 2,
  ): Promise<Response> {
    const stationRunId = `${EXAM_RUN_ID}:station:${stationOrder}`;
    const scenarioId = stationOrder === 1 ? SCENARIO_A : SCENARIO_B;
    const base = stationOrder === 1 ? 60 : 1320;
    const events = [
      { eventType: "encounter.started", formAtSecond: base },
      { eventType: "encounter.ended", formAtSecond: base + 900 },
      { eventType: "note.started", formAtSecond: base + 900 },
      { eventType: "note.submitted", formAtSecond: base + 1200 },
      { eventType: "station.advanced", formAtSecond: base + 1200 },
    ];
    let response: Response | undefined;
    for (const [sequence, event] of events.entries()) {
      response = await app.request(`/exam-runs/${EXAM_RUN_ID}/phase-events`, {
        method: "POST",
        headers: { "content-type": "application/json", ...learnerAuth() },
        body: JSON.stringify({
          learnerId: LEARNER_ID,
          stationRunId,
          sequence,
          eventType: event.eventType,
          scenarioId,
          stationOrder,
          atSecond: event.formAtSecond,
          formAtSecond: event.formAtSecond,
          ...(event.eventType === "station.advanced"
            ? {
                advanceReason: stationOrder === 1
                  ? "patient_note_submitted_advancing"
                  : "last_station_note_submitted_exam_complete",
              }
            : {}),
        }),
      });
      expect(response.status).toBe(201);
    }
    return response as Response;
  }

  async function startRun(app: ReturnType<typeof compose>["app"]): Promise<void> {
    const created = await app.request(ASSEMBLED_EXAM_RUNS_PATH, {
      method: "POST",
      headers: { "content-type": "application/json", ...learnerAuth() },
      body: JSON.stringify(startBody()),
    });
    expect(created.status).toBe(201);
  }

  it("seals the attempt record when the last station completes and serves it with replay order", async () => {
    const sink = memorySink();
    const composed = compose(sink);
    await startRun(composed.app);
    await admitStation(composed.app, 1);
    await admitStation(composed.app, 2);

    const sealed = await composed.app.request(`/assembled-exam-runs/${EXAM_RUN_ID}/sealed-record`, {
      headers: learnerAuth(),
    });
    const body = await json(sealed);
    expect(sealed.status).toBe(200);
    expect(body["examRunId"]).toBe(EXAM_RUN_ID);
    const record = body["record"] as {
      manifestId: string;
      examRunId: string;
      learnerId: string;
      status: string;
      stations: Array<{
        stationOrder: number;
        admittedPhaseRefs: Array<{ eventType: string }>;
        outcome: { phase: string; noteSubmitted: boolean; advanceReason: string | null };
      }>;
      breaks: unknown[];
      examEquivalenceGate: boolean;
    };
    expect(record.manifestId).toBe(`attempt_manifest_${EXAM_RUN_ID}`);
    expect(record.examRunId).toBe(EXAM_RUN_ID);
    expect(record.learnerId).toBe(LEARNER_ID);
    expect(record.status).toBe("sealed");
    expect(record.stations).toHaveLength(2);
    expect(record.stations[0]?.admittedPhaseRefs.map((ref) => ref.eventType)).toEqual([
      "encounter.started", "encounter.ended", "note.started", "note.submitted", "station.advanced",
    ]);
    expect(record.stations[0]?.outcome).toMatchObject({
      phase: "complete",
      noteSubmitted: true,
      advanceReason: "patient_note_submitted_advancing",
    });
    expect(record.stations[1]?.outcome.advanceReason).toBe("last_station_note_submitted_exam_complete");
    expect(record.breaks).toEqual([]);
    expect(record.examEquivalenceGate).toBe(false);
    const replayOrder = body["replayOrder"] as Array<{ kind: string; stationOrder: number }>;
    expect(replayOrder.map((segment) => segment.kind)).toEqual(["station", "station"]);
    expect(replayOrder.map((segment) => segment.stationOrder)).toEqual([1, 2]);
    expect(sink.runs.get(EXAM_RUN_ID)?.sealedRecord?.manifestId).toBe(record.manifestId);
  });

  it("returns 409 before completion, 404 for unknown runs, and refuses another learner", async () => {
    const sink = memorySink();
    const composed = compose(sink);
    await startRun(composed.app);

    const early = await composed.app.request(`/assembled-exam-runs/${EXAM_RUN_ID}/sealed-record`, {
      headers: learnerAuth(),
    });
    expect(early.status).toBe(409);
    expect((await json(early))["error"]).toBe("exam_not_finished");

    const missing = await composed.app.request("/assembled-exam-runs/exam_run_unknown/sealed-record", {
      headers: learnerAuth(),
    });
    expect(missing.status).toBe(404);
    expect((await json(missing))["error"]).toBe("assembled_exam_run_not_found");

    await admitStation(composed.app, 1);
    await admitStation(composed.app, 2);
    const other = await composed.app.request(`/assembled-exam-runs/${EXAM_RUN_ID}/sealed-record`, {
      headers: learnerAuth(OTHER_LEARNER_ID),
    });
    expect(other.status).toBe(403);
    expect((await json(other))["reason"]).toBe("run_ownership_required");
  });

  it("sealing twice returns the same record", async () => {
    const sink = memorySink();
    const composed = compose(sink);
    await startRun(composed.app);
    await admitStation(composed.app, 1);
    const finalResponse = await admitStation(composed.app, 2);
    expect(finalResponse.status).toBe(201);

    const first = await composed.app.request(`/assembled-exam-runs/${EXAM_RUN_ID}/sealed-record`, {
      headers: learnerAuth(),
    });
    const firstBody = await json(first);
    expect(first.status).toBe(200);

    const retry = await composed.app.request(`/exam-runs/${EXAM_RUN_ID}/phase-events`, {
      method: "POST",
      headers: { "content-type": "application/json", ...learnerAuth() },
      body: JSON.stringify({
        learnerId: LEARNER_ID,
        stationRunId: `${EXAM_RUN_ID}:station:2`,
        sequence: 4,
        eventType: "station.advanced",
        scenarioId: SCENARIO_B,
        stationOrder: 2,
        atSecond: 2520,
        formAtSecond: 2520,
        advanceReason: "last_station_note_submitted_exam_complete",
      }),
    });
    expect(retry.status).toBe(201);

    const second = await composed.app.request(`/assembled-exam-runs/${EXAM_RUN_ID}/sealed-record`, {
      headers: learnerAuth(),
    });
    const secondBody = await json(second);
    expect(second.status).toBe(200);
    expect(secondBody["record"]).toEqual(firstBody["record"]);
  });

  it("keeps session start available beside exam-run routes", async () => {
    const app = composeWithSessions().app;
    const session = await app.request("/sessions", {
      method: "POST",
      headers: { "content-type": "application/json", ...learnerAuth() },
      body: JSON.stringify({ learnerId: LEARNER_ID, consentAccepted: true }),
    });
    expect(session.status).toBe(201);
    const exam = await app.request(ASSEMBLED_EXAM_RUNS_PATH, {
      method: "POST",
      headers: { "content-type": "application/json", ...learnerAuth() },
      body: JSON.stringify(startBody()),
    });
    expect(exam.status).toBe(201);
  });
});

describe("real exam time", () => {
  const START_MS = Date.parse("2026-12-31T09:00:00.000Z");
  const STATION_1 = `${EXAM_RUN_ID}:station:1`;

  afterEach(() => {
    vi.useRealTimers();
  });

  type ClockContract = {
    stationOrder: number;
    nowFormSecond: number;
    remainingEncounterSeconds: number;
    remainingNoteSeconds: number;
    overdueSteps: string[];
  };
  type StepTime = { eventType: string; reportedFormSecond: number; serverFormSecond: number | null; lateBySeconds: number };

  function examAt(sink = memorySink()) {
    vi.useFakeTimers({ toFake: ["Date"], now: START_MS });
    const composed = compose(sink);
    const auth = { "content-type": "application/json", ...learnerAuth() };
    return {
      sink,
      /** Move the server's clock to this many seconds after the exam began. */
      at: (seconds: number) => vi.setSystemTime(START_MS + seconds * 1000),
      start: async () =>
        composed.app.request(ASSEMBLED_EXAM_RUNS_PATH, { method: "POST", headers: auth, body: JSON.stringify(startBody()) }),
      send: async (sequence: number, eventType: string, formAtSecond: number) => {
        const response = await composed.app.request(`/exam-runs/${EXAM_RUN_ID}/phase-events`, {
          method: "POST",
          headers: auth,
          body: JSON.stringify({
            learnerId: LEARNER_ID,
            stationRunId: STATION_1,
            scenarioId: SCENARIO_A,
            stationOrder: 1,
            sequence,
            eventType,
            atSecond: formAtSecond,
            formAtSecond,
            ...(eventType === "station.advanced" ? { advanceReason: "patient_note_submitted_advancing" } : {}),
          }),
        });
        expect(response.status).toBe(201);
        return json(response);
      },
      read: async () => {
        const body = await json(await composed.app.request(`/exam-runs/${EXAM_RUN_ID}`, { headers: auth }));
        return { body, clock: body["clock"] as ClockContract | null, steps: body["stepTimes"] as StepTime[] };
      },
    };
  }

  it("has no clock until the encounter starts, then counts down on the server", async () => {
    const exam = examAt();
    expect((await json(await exam.start()))["clock"]).toBeNull();

    await exam.send(0, "encounter.started", 60);
    exam.at(300);
    expect((await exam.read()).clock).toEqual({
      stationOrder: 1,
      nowFormSecond: 360,
      remainingEncounterSeconds: 600,
      remainingNoteSeconds: 0,
      overdueSteps: [],
    });
  });

  it("shows an encounter past its time without ending it or cutting the learner off", async () => {
    const exam = examAt();
    await exam.start();
    await exam.send(0, "encounter.started", 60);
    exam.at(2000);

    const { body, clock } = await exam.read();
    expect(clock?.remainingEncounterSeconds).toBe(0);
    expect(clock?.overdueSteps).toEqual(["encounter.ended", "note.started", "note.submitted", "station.advanced"]);
    expect(body["admittedPhaseEvents"]).toHaveLength(1);
    expect(exam.sink.runs.get(EXAM_RUN_ID)?.admittedPhaseEvents).toHaveLength(1);

    await exam.send(1, "encounter.ended", 200);
    await exam.send(2, "note.started", 200);
    expect((await exam.read()).clock?.remainingNoteSeconds).toBe(300);
  });

  it("marks a step late by the server's clock when the browser reports it as early", async () => {
    const exam = examAt();
    await exam.start();
    await exam.send(0, "encounter.started", 60);
    exam.at(1000);
    await exam.send(1, "encounter.ended", 200);
    await exam.send(2, "note.started", 200);
    exam.at(1303);
    await exam.send(3, "note.submitted", 500);
    await exam.send(4, "station.advanced", 500);

    const { clock, steps } = await exam.read();
    expect(steps.map((step) => [step.eventType, step.reportedFormSecond, step.serverFormSecond, step.lateBySeconds])).toEqual([
      ["encounter.started", 60, 60, 0],
      ["encounter.ended", 200, 1060, 100],
      ["note.started", 200, 1060, 0],
      // Three seconds over is arrival time, not lateness.
      ["note.submitted", 500, 1363, 0],
      ["station.advanced", 500, 1363, 0],
    ]);
    expect(clock).toBeNull();
  });

  it("never runs backwards when the server's own clock is set back", async () => {
    const exam = examAt();
    await exam.start();
    await exam.send(0, "encounter.started", 60);
    exam.at(500);
    await exam.send(1, "encounter.ended", 560);
    exam.at(100);
    await exam.send(2, "note.started", 560);

    const { clock, steps } = await exam.read();
    expect(steps.map((step) => step.serverFormSecond)).toEqual([60, 560, 560]);
    expect(clock?.nowFormSecond).toBe(560);
  });

  it("reports no time for older records that carry no server timestamps", async () => {
    const exam = examAt();
    await exam.start();
    await exam.send(0, "encounter.started", 60);
    const stored = exam.sink.runs.get(EXAM_RUN_ID);
    for (const event of stored?.admittedPhaseEvents ?? []) {
      delete event.recordedAtIso;
    }

    const { clock, steps } = await exam.read();
    expect(clock).toBeNull();
    expect(steps).toEqual([expect.objectContaining({ eventType: "encounter.started", serverFormSecond: null, lateBySeconds: 0 })]);
  });
});
