import { edChestPainScenario } from "@openclinxr/scenario-fixtures/ed-chest-pain";
import { pediatricAsthmaScenario } from "@openclinxr/scenario-fixtures/pediatric-asthma";
import {
  createLearnerCanonicalPhaseTraceStore,
  createMultiStationExamRuntime,
  LEARNER_CANONICAL_PHASE_TYPES,
  type LearnerCanonicalPhaseTraceStore,
} from "@openclinxr/xr-runtime-state";
import { describe, expect, it } from "vitest";
import { isTrackedExamRunId, trackExamRun } from "@xr-scene-lib/exam-run-tracker";

const EXAM = "exam_tracked_001";
const FIRST = edChestPainScenario.scenarioId;
const SECOND = pediatricAsthmaScenario.scenarioId;
const RUN = createMultiStationExamRuntime({
  examRunId: EXAM,
  scenarios: [
    { ...edChestPainScenario, status: "approved" },
    { ...pediatricAsthmaScenario, status: "approved" },
  ],
});
const OFFSETS = RUN.queue.stationQueue.map((station) => station.timing.doorway.startsAtSecond);

type StepBody = {
  stationRunId: string;
  scenarioId: string;
  stationOrder: number;
  sequence: number;
  eventType: (typeof LEARNER_CANONICAL_PHASE_TYPES)[number];
  atSecond: number;
  formAtSecond: number;
  advanceReason?: string;
};
type StoredStep = StepBody & { atMs: number };
type WindowBody = { stationOrder: number; encounter: { startsAtSecond: number; endsAtSecond: number }; note: { startsAtSecond: number; endsAtSecond: number } };

/** Follows the server's rules: one station at a time, steps in order, its own clock. */
function examServer() {
  const start = Date.parse("2026-12-31T09:00:00.000Z");
  let nowMs = start;
  let created: { timingPlan: { stationWindows: WindowBody[] } } | null = null;
  const steps: StoredStep[] = [];
  let answers: Array<number | "dropped"> = [];

  const stations = RUN.queue.stationQueue.map((station) => ({
    stationOrder: station.stationOrder,
    slotId: station.slotId,
    stationRunId: `${EXAM}:station:${station.stationOrder}`,
    scenarioId: station.scenarioId as string,
    scenarioVersion: station.scenarioVersion as number,
  }));
  const of = (stationRunId: string) => steps.filter((step) => step.stationRunId === stationRunId);
  const phaseOf = (eventType: string) =>
    eventType === "station.advanced" ? "complete" : eventType.startsWith("note.") ? "note" : "encounter";
  const ref = (step: StepBody) => `durable://station-runs/${step.stationRunId}/events/${step.sequence}`;

  function record() {
    const current = stations.find((station) => of(station.stationRunId).length < 5);
    const own = current ? of(current.stationRunId) : [];
    const window = created?.timingPlan.stationWindows.find((entry) => entry.stationOrder === current?.stationOrder);
    const first = own[0];
    const last = own.at(-1);
    return {
      examRunId: EXAM,
      stationRunId: current?.stationRunId ?? null,
      examFormId: RUN.examFormId,
      blueprintId: RUN.blueprintId,
      action: !current ? "exam_complete" : last?.eventType === "note.submitted" ? "advance_station" : "resume_station",
      currentStation: current
        ? {
            ...current,
            assembledStation: {
              examRunId: EXAM,
              scenarioId: current.scenarioId,
              stationOrder: current.stationOrder,
              formTiming: { encounter: window?.encounter, note: window?.note },
            },
            lifecycle: {
              lastAdmittedEventType: last?.eventType ?? null,
              nextExpectedEventType: LEARNER_CANONICAL_PHASE_TYPES[own.length] ?? null,
              admittedEventTypes: own.map((step) => step.eventType),
              durableEventRefs: own.map(ref),
              noteSubmitted: own.length >= 4,
              phase: last ? phaseOf(last.eventType) : "not_started",
            },
          }
        : null,
      orderedStations: stations,
      admittedPhaseEvents: steps.map(({ atMs, ...step }) => ({
        ...step,
        examRunId: EXAM,
        durableEventRef: ref(step),
        phase: phaseOf(step.eventType),
        source: "learner_ui",
        recordedAtIso: new Date(atMs).toISOString(),
      })),
      durableEventRefs: steps.map(ref),
      omissions: [],
      clock: current && first
        ? { stationOrder: current.stationOrder, nowFormSecond: first.formAtSecond + Math.floor((nowMs - first.atMs) / 1000) }
        : null,
      claimBoundary: "assembled_exam_resume_not_exam_equivalence",
      notEvidenceFor: ["exam_equivalence"],
      examEquivalenceGate: false,
    };
  }

  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
  const fetcher = (async (request: RequestInfo | URL, init?: RequestInit) => {
    const url = String(request);
    if (init?.method !== "POST") {
      return created ? reply(200, record()) : reply(404, {});
    }
    const body = JSON.parse(String(init.body)) as unknown;
    if (!url.endsWith("/phase-events")) {
      created = body as typeof created;
      return reply(201, record());
    }
    const answer = answers.shift();
    if (answer === "dropped") throw new TypeError("fetch failed");
    if (answer !== undefined) return reply(answer, {});
    const step = body as StepBody;
    const own = of(step.stationRunId);
    const last = own.at(-1);
    const inOrder = step.sequence === own.length && LEARNER_CANONICAL_PHASE_TYPES[own.length] === step.eventType
      && step.atSecond >= (last?.atSecond ?? 0) && step.formAtSecond >= (last?.formAtSecond ?? 0);
    if (!inOrder || (step.eventType === "station.advanced") !== (step.advanceReason !== undefined)) {
      return reply(409, {});
    }
    steps.push({ ...step, atMs: nowMs });
    return reply(201, record());
  }) as typeof fetch;

  return {
    fetcher,
    steps,
    at: (seconds: number) => {
      nowMs = start + seconds * 1000;
    },
    answerWith: (next: Array<number | "dropped">) => {
      answers = next;
    },
    windows: () => created?.timingPlan.stationWindows ?? [],
  };
}

function trace(scenarioId: string, taken: ReadonlyArray<readonly [StepBody["eventType"], number]> = []): LearnerCanonicalPhaseTraceStore {
  const stationOrder = scenarioId === FIRST ? 1 : 2;
  const store = createLearnerCanonicalPhaseTraceStore({ examRunId: EXAM, stationRunId: "page", scenarioId, stationOrder });
  return {
    ...store,
    localEvents: taken.map(([eventType, atSecond], sequence) => ({
      stationRunId: "page",
      sequence,
      eventType,
      occurredAt: new Date(atSecond * 1000).toISOString(),
      atSecond,
      source: "learner_ui",
      payload: {
        examRunId: EXAM,
        scenarioId,
        stationOrder,
        formAtSecond: (OFFSETS[stationOrder - 1] ?? 0) + atSecond,
        advanceReason: "patient_note_submitted_advancing",
      },
    })),
  };
}

function openPage(
  server: ReturnType<typeof examServer>,
  options: { scenarioId?: string; phaseTrace?: LearnerCanonicalPhaseTraceStore; stored?: Record<string, LearnerCanonicalPhaseTraceStore>; stationSeconds?: { encounter: number; note: number } } = {},
) {
  const status: Array<string | null> = [];
  const scenarioId = options.scenarioId ?? FIRST;
  return {
    status,
    opened: (async () => {
      const { fetchLearnerAssembledExamRunAggregate } = await import("@xr-scene-lib/phase-trace-loader");
      const existing = await fetchLearnerAssembledExamRunAggregate({ baseUrl: "http://api", examRunId: EXAM, fetch: server.fetcher });
      return trackExamRun({
        baseUrl: "http://api",
        examRunId: EXAM,
        learnerId: "learner_1",
        examScenarioId: scenarioId,
        run: RUN,
        durable: existing.found ? existing.aggregate : null,
        stationSeconds: options.stationSeconds ?? { encounter: 900, note: 600 },
        elapsedSecond: 2,
        phaseTrace: options.phaseTrace ?? trace(scenarioId),
        readStoredPhaseTrace: (id) => (options.stored?.[id] ? JSON.stringify(options.stored[id]) : null),
        onStatus: (problem) => status.push(problem),
        fetch: server.fetcher,
        retryDelayMs: 0,
      });
    })(),
  };
}

const sent = (server: ReturnType<typeof examServer>) => server.steps.map((step) => `${step.stationOrder}:${step.eventType}`);

describe("tracking an exam on the server", () => {
  it("records the start on the first visit, with the lengths this page gives the learner", async () => {
    const server = examServer();
    const page = await openPage(server, { stationSeconds: { encounter: 120, note: 60 } }).opened;

    expect(sent(server)).toEqual(["1:encounter.started"]);
    expect(page.elapsedSecond).toBe(2);
    const window = server.windows()[0];
    expect((window?.encounter.endsAtSecond ?? 0) - (window?.encounter.startsAtSecond ?? 0)).toBe(120);
    expect((window?.note.endsAtSecond ?? 0) - (window?.note.startsAtSecond ?? 0)).toBe(60);
  });

  it("gives a reloaded page the time that really passed", async () => {
    const server = examServer();
    await openPage(server).opened;
    server.at(400);

    const reloaded = await openPage(server).opened;
    expect(reloaded.elapsedSecond).toBe(402);
    expect(sent(server)).toEqual(["1:encounter.started"]);
  });

  it("sends each step once, in order", async () => {
    const server = examServer();
    const page = await openPage(server).opened;
    page.record(trace(FIRST, [["encounter.ended", 300], ["note.started", 300]]));
    page.record(trace(FIRST, [["encounter.ended", 300], ["note.started", 300], ["note.submitted", 500], ["station.advanced", 500]]));
    await page.settled();

    expect(sent(server)).toEqual([
      "1:encounter.started", "1:encounter.ended", "1:note.started", "1:note.submitted", "1:station.advanced",
    ]);
    expect(server.steps.map((step) => step.advanceReason)).toEqual([
      undefined, undefined, undefined, undefined, "patient_note_submitted_advancing",
    ]);
  });

  it("restores the note phase in a browser that has no record of it", async () => {
    const server = examServer();
    const page = await openPage(server).opened;
    page.record(trace(FIRST, [["encounter.ended", 300], ["note.started", 300]]));
    await page.settled();
    server.at(350);

    const elsewhere = await openPage(server).opened;
    expect(elsewhere.phaseTrace.localEvents.map((event) => [event.eventType, event.atSecond])).toEqual([
      ["encounter.ended", 300],
      ["note.started", 300],
    ]);
    expect(elsewhere.elapsedSecond).toBe(352);
  });

  it("keeps the page's own steps when they are ahead, and sends them", async () => {
    const server = examServer();
    await openPage(server).opened;
    const ahead = trace(FIRST, [["encounter.ended", 300], ["note.started", 300]]);

    const reloaded = await openPage(server, { phaseTrace: ahead }).opened;
    expect(reloaded.phaseTrace).toBe(ahead);
    expect(sent(server)).toEqual(["1:encounter.started", "1:encounter.ended", "1:note.started"]);
  });

  it("finishes the previous station when its last steps never arrived", async () => {
    const server = examServer();
    await openPage(server).opened;
    const finished = trace(FIRST, [["encounter.ended", 300], ["note.started", 300], ["note.submitted", 500], ["station.advanced", 500]]);

    const next = await openPage(server, { scenarioId: SECOND, stored: { [FIRST]: finished } }).opened;
    expect(sent(server)).toEqual([
      "1:encounter.started", "1:encounter.ended", "1:note.started", "1:note.submitted", "1:station.advanced", "2:encounter.started",
    ]);
    expect(next.elapsedSecond).toBe(2);
  });

  it("does not record a page that is at another station than the learner", async () => {
    const server = examServer();
    await openPage(server).opened;

    await expect(openPage(server, { scenarioId: SECOND }).opened).rejects.toThrow(/at station 1/);
    expect(sent(server)).toEqual(["1:encounter.started"]);
  });

  it("refuses a station that the server's exam does not have", async () => {
    const server = examServer();
    await expect(openPage(server, { scenarioId: "not_in_this_exam_v1" }).opened).rejects.toThrow(/not part of the exam/);
    expect(server.steps).toEqual([]);
  });

  it("tries again after a dropped connection", async () => {
    const server = examServer();
    server.answerWith(["dropped", 503]);
    const page = openPage(server);
    await page.opened;

    expect(sent(server)).toEqual(["1:encounter.started"]);
    expect(page.status).toEqual([]);
  });

  it("says when steps are not being saved, and stops saying it once they are", async () => {
    const server = examServer();
    const page = openPage(server);
    const run = await page.opened;
    server.answerWith([403]);
    run.record(trace(FIRST, [["encounter.ended", 300], ["note.started", 300]]));
    await run.settled();
    expect(page.status).toEqual([expect.stringContaining("403")]);

    run.record(trace(FIRST, [["encounter.ended", 300], ["note.started", 300], ["note.submitted", 500], ["station.advanced", 500]]));
    await run.settled();
    expect(sent(server)).toHaveLength(5);
    expect(page.status.at(-1)).toBeNull();
  });

  it("has nothing left to record once the exam is complete", async () => {
    const server = examServer();
    const all = [["encounter.ended", 300], ["note.started", 300], ["note.submitted", 500], ["station.advanced", 500]] as const;
    await openPage(server, { phaseTrace: trace(FIRST, all) }).opened.catch(() => undefined);
    await openPage(server, { scenarioId: SECOND, phaseTrace: trace(SECOND, all) }).opened;
    expect(server.steps).toHaveLength(10);

    const after = await openPage(server, { scenarioId: SECOND }).opened;
    expect(after.aggregate.action).toBe("exam_complete");
    expect(after.elapsedSecond).toBeNull();
    after.record(trace(SECOND, all));
    await after.settled();
    expect(server.steps).toHaveLength(10);
  });

  it("leaves practice visits alone", () => {
    expect(isTrackedExamRunId("local_mabc123")).toBe(false);
    expect(isTrackedExamRunId(EXAM)).toBe(true);
  });
});
