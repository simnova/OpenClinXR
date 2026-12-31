/**
 * Keeps the server's record of one learner's exam up to date from the browser.
 *
 * The server stamps each step as it arrives, so its record holds the time that
 * really passed. After a reload the page takes its clock and its phase from
 * that record. Nothing here ends an encounter or a note.
 */
import type { ExamFormRunState } from "@openclinxr/exam-assembly";
import {
  createLearnerCanonicalPhaseTraceStore,
  LEARNER_CANONICAL_PHASE_TYPES,
  type LearnerCanonicalPhaseTraceStore,
  restoreLearnerCanonicalPhaseTraceFromJson,
} from "@openclinxr/xr-runtime-state";
import {
  fetchLearnerAssembledExamRunAggregate,
  type LearnerAssembledExamRunAggregate,
} from "@xr-scene-lib/phase-trace-loader";

type StepType = (typeof LEARNER_CANONICAL_PHASE_TYPES)[number];
type Step = { eventType: StepType; atSecond: number; formAtSecond: number; advanceReason?: string };
type Station = Pick<
  NonNullable<LearnerAssembledExamRunAggregate["currentStation"]>,
  "stationOrder" | "scenarioId" | "stationRunId"
>;

export type TrackedExamRun = {
  /** The server's record after everything this page knew was sent. */
  aggregate: LearnerAssembledExamRunAggregate;
  /** Seconds since this station began, or null when the server gives no time. */
  elapsedSecond: number | null;
  /** The phase trace to continue with; the server's when it is further along. */
  phaseTrace: LearnerCanonicalPhaseTraceStore;
  /** Send the steps the server does not have yet. A failed step is sent again with the next one. */
  record(store: LearnerCanonicalPhaseTraceStore): void;
  /** Resolves when every step handed over so far was sent or failed. */
  settled(): Promise<void>;
};

export type TrackExamRunInput = {
  baseUrl: string;
  examRunId: string;
  learnerId: string;
  examScenarioId: string;
  run: ExamFormRunState;
  durable: LearnerAssembledExamRunAggregate | null;
  /** The encounter and note lengths this page gives the learner. */
  stationSeconds: { encounter: number; note: number };
  /** Page seconds at which the encounter began, for a station the server has not seen. */
  elapsedSecond: number;
  phaseTrace: LearnerCanonicalPhaseTraceStore;
  /** The phase trace this browser stored for another station of the same exam. */
  readStoredPhaseTrace: (scenarioId: string) => string | null;
  /** The problem while steps are not reaching the server, and null once they do again. */
  onStatus: (problem: string | null) => void;
  /** Wait before a failed request is tried again. */
  retryDelayMs?: number;
  fetch?: typeof fetch;
};

/** A generated practice id is reused by later visits, so real time says nothing about it. */
export function isTrackedExamRunId(examRunId: string): boolean {
  return !examRunId.startsWith("local_");
}

export async function trackExamRun(input: TrackExamRunInput): Promise<TrackedExamRun> {
  const read = async (): Promise<LearnerAssembledExamRunAggregate> => {
    const result = await fetchLearnerAssembledExamRunAggregate({
      baseUrl: input.baseUrl,
      examRunId: input.examRunId,
      ...(input.fetch === undefined ? {} : { fetch: input.fetch }),
    });
    if (!result.found) {
      throw new Error("the exam record is missing on the server");
    }
    return result.aggregate;
  };

  let aggregate = input.durable;
  if (!aggregate) {
    await post(input, "/exam-runs", {
      learnerId: input.learnerId,
      consentAccepted: true,
      examRunId: input.examRunId,
      examForm: input.run.form,
      timingPlan: timingPlanFor(input.run, input.stationSeconds),
    });
    aggregate = await read();
  }

  if (!aggregate.orderedStations.some((entry) => entry.scenarioId === input.examScenarioId)) {
    throw new Error("this station is not part of the exam on the server");
  }

  // The previous page may have closed before its last steps reached the server.
  const behind = aggregate.currentStation;
  if (behind && behind.scenarioId !== input.examScenarioId) {
    const catchUp = createStepSender(input, behind, lastStep(aggregate, behind));
    catchUp.send(stepsFrom(storedTrace(input, behind)));
    await catchUp.settled();
    aggregate = await read();
  }

  const station = aggregate.currentStation;
  if (!station) {
    return { aggregate, elapsedSecond: null, phaseTrace: input.phaseTrace, record: () => undefined, settled: async () => undefined };
  }
  if (station.scenarioId !== input.examScenarioId) {
    throw new Error(`the server has this learner at station ${station.stationOrder}, not at the one on this page`);
  }

  const offset = stationOffset(input.run, station.stationOrder);
  const sender = createStepSender(input, station, lastStep(aggregate, station));
  sender.send([
    { eventType: "encounter.started", atSecond: input.elapsedSecond, formAtSecond: offset + input.elapsedSecond },
    ...stepsFrom(input.phaseTrace),
  ]);
  await sender.settled();
  aggregate = await read();

  return {
    aggregate,
    elapsedSecond: elapsedAt(aggregate, station, offset),
    phaseTrace: furthestTrace(input.phaseTrace, aggregate, station),
    record: (store) => sender.send(stepsFrom(store)),
    settled: sender.settled,
  };
}

function stepRank(eventType: string): number {
  return (LEARNER_CANONICAL_PHASE_TYPES as readonly string[]).indexOf(eventType);
}

function stationEvents(aggregate: LearnerAssembledExamRunAggregate, station: Station) {
  return aggregate.admittedPhaseEvents.filter((event) => event.stationRunId === station.stationRunId);
}

function lastStep(aggregate: LearnerAssembledExamRunAggregate, station: Station): Step | undefined {
  return stationEvents(aggregate, station).at(-1);
}

function stationOffset(run: ExamFormRunState, stationOrder: number): number {
  return run.queue.stationQueue.find((station) => station.stationOrder === stationOrder)?.timing.doorway.startsAtSecond ?? 0;
}

function elapsedAt(aggregate: LearnerAssembledExamRunAggregate, station: Station, offset: number): number | null {
  if (!aggregate.clock || aggregate.clock.stationOrder !== station.stationOrder) {
    return null;
  }
  return Math.max(0, aggregate.clock.nowFormSecond - offset, lastStep(aggregate, station)?.atSecond ?? 0);
}

function stepsFrom(store: LearnerCanonicalPhaseTraceStore): Step[] {
  return store.localEvents
    .filter((event) => stepRank(event.eventType) > 0)
    .map((event) => ({
      eventType: event.eventType as StepType,
      atSecond: event.atSecond,
      formAtSecond: Number(event.payload["formAtSecond"]),
      ...(typeof event.payload["advanceReason"] === "string" ? { advanceReason: event.payload["advanceReason"] } : {}),
    }));
}

function storedTrace(input: TrackExamRunInput, station: Station): LearnerCanonicalPhaseTraceStore {
  return restoreLearnerCanonicalPhaseTraceFromJson(
    createLearnerCanonicalPhaseTraceStore({
      examRunId: input.examRunId,
      stationRunId: station.stationRunId,
      scenarioId: station.scenarioId,
      stationOrder: station.stationOrder,
    }),
    input.readStoredPhaseTrace(station.scenarioId),
  );
}

/** Another browser, or cleared site data, leaves this page behind the server. */
function furthestTrace(
  local: LearnerCanonicalPhaseTraceStore,
  aggregate: LearnerAssembledExamRunAggregate,
  station: Station,
): LearnerCanonicalPhaseTraceStore {
  const events = stationEvents(aggregate, station);
  const localRank = Math.max(0, ...stepsFrom(local).map((step) => stepRank(step.eventType)));
  if (stepRank(events.at(-1)?.eventType ?? "") <= localRank) {
    return local;
  }
  return {
    ...local,
    persistedEvents: [],
    localEvents: events.slice(1).map((event, index) => ({
      stationRunId: local.stationRunId,
      sequence: index,
      eventType: event.eventType,
      occurredAt: event.recordedAtIso,
      atSecond: event.atSecond,
      source: event.source,
      payload: {
        examRunId: local.examRunId,
        scenarioId: local.scenarioId,
        stationOrder: local.stationOrder,
        phase: event.phase,
        formAtSecond: event.formAtSecond,
        provenance: "server_exam_record",
        ...(event.advanceReason === undefined ? {} : { advanceReason: event.advanceReason }),
      },
    })),
  };
}

function createStepSender(input: TrackExamRunInput, station: Station, admitted: Step | undefined) {
  let last = admitted;
  let queue: Promise<void> = Promise.resolve();
  let failing = false;

  async function sendMissing(steps: readonly Step[]): Promise<void> {
    for (const step of steps) {
      const sequence = stepRank(step.eventType);
      if (sequence !== (last ? stepRank(last.eventType) : -1) + 1) {
        continue;
      }
      // A step taken before the clock was corrected still comes after the one before it.
      const atSecond = Math.max(step.atSecond, last?.atSecond ?? 0);
      const formAtSecond = Math.max(step.formAtSecond, last?.formAtSecond ?? 0);
      await post(input, `/exam-runs/${encodeURIComponent(input.examRunId)}/phase-events`, {
        learnerId: input.learnerId,
        stationRunId: station.stationRunId,
        scenarioId: station.scenarioId,
        stationOrder: station.stationOrder,
        sequence,
        eventType: step.eventType,
        atSecond,
        formAtSecond,
        source: "learner_ui",
        ...(step.eventType === "station.advanced" ? { advanceReason: step.advanceReason ?? step.eventType } : {}),
      });
      last = { ...step, atSecond, formAtSecond };
    }
  }

  return {
    send(steps: readonly Step[]): void {
      queue = queue.then(() => sendMissing(steps)).then(
        () => {
          if (failing) input.onStatus(null);
          failing = false;
        },
        (error: unknown) => {
          failing = true;
          input.onStatus(error instanceof Error ? error.message : String(error));
        },
      );
    },
    settled: () => queue,
  };
}

function timingPlanFor(run: ExamFormRunState, seconds: TrackExamRunInput["stationSeconds"]) {
  const lasting = (startsAtSecond: number, durationSeconds: number) => ({
    startsAtSecond,
    endsAtSecond: startsAtSecond + durationSeconds,
    durationSeconds,
  });
  return {
    blueprintId: run.blueprintId,
    stationWindows: run.queue.stationQueue.map((station) => ({
      stationOrder: station.stationOrder,
      slotId: station.slotId,
      label: station.label,
      doorway: station.timing.doorway,
      encounter: lasting(station.timing.encounter.startsAtSecond, seconds.encounter),
      note: lasting(station.timing.note.startsAtSecond, seconds.note),
    })),
    breakCheckpoints: run.queue.breakCheckpoints,
    breakWindows: run.queue.breakWindows,
    totalStationTimeSeconds: run.queue.totalStationTimeSeconds,
    totalBreakTimeSeconds: run.queue.totalBreakTimeSeconds,
    totalFormTimeSeconds: run.queue.totalFormTimeSeconds,
  };
}

const ATTEMPTS = 3;

/** A dropped connection or a busy server gets another try; a refusal does not. */
async function post(
  input: Pick<TrackExamRunInput, "baseUrl" | "fetch" | "retryDelayMs">,
  path: string,
  body: unknown,
): Promise<void> {
  const send = input.fetch ?? globalThis.fetch;
  let problem = "";
  for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
    const status = await send(`${input.baseUrl.replace(/\/$/, "")}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      keepalive: path.endsWith("/phase-events"),
    }).then((response) => response.status, () => 0);
    if (status >= 200 && status < 300) {
      return;
    }
    problem = status === 0 ? "the server cannot be reached" : `the server refused ${path} (${status})`;
    if (status !== 0 && status < 500) {
      break;
    }
    if (attempt < ATTEMPTS) {
      await new Promise((resolve) => setTimeout(resolve, input.retryDelayMs ?? 1000));
    }
  }
  throw new Error(problem);
}
