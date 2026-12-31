import type { AssembledExamResumeDecision } from "@openclinxr/scenario-runtime";
import type { ApiAssembledExamAdmittedPhaseEvent, ApiAssembledExamRunRecord } from "../runtime-durable-store.js";

/**
 * Real exam time, measured from the moments this server received each step.
 *
 * The learner's browser reports its own seconds, and its clock restarts when
 * the page reloads. These figures use the server's timestamps, so a reload
 * gives no time back. They are shown to the learner and to faculty; no step is
 * refused, forced or admitted because of them.
 */

type PhaseEvent = ApiAssembledExamAdmittedPhaseEvent;

/** A step sent on time still needs a moment to arrive: only a longer gap counts as late. */
const ARRIVAL_ALLOWANCE_SECONDS = 5;

export type ExamStepTime = {
  stationOrder: number;
  scenarioId: string;
  eventType: PhaseEvent["eventType"];
  reportedFormSecond: number;
  /** Null when the record predates server timestamps. */
  serverFormSecond: number | null;
  lateBySeconds: number;
};

function receivedAtMs(event: PhaseEvent | undefined): number | undefined {
  const parsed = Date.parse(event?.recordedAtIso ?? "");
  return Number.isFinite(parsed) ? parsed : undefined;
}

function stationEvents(record: ApiAssembledExamRunRecord, stationRunId: string): PhaseEvent[] {
  return record.admittedPhaseEvents
    .filter((event) => event.stationRunId === stationRunId)
    .sort((left, right) => left.sequence - right.sequence);
}

/** Form second at a given moment, counted from the station's own start. */
function serverFormSecond(events: readonly PhaseEvent[], atMs: number | undefined): number | undefined {
  const start = events[0];
  const startMs = receivedAtMs(start);
  if (!start || startMs === undefined || atMs === undefined) {
    return undefined;
  }
  return start.formAtSecond + Math.max(0, Math.floor((atMs - startMs) / 1000));
}

/**
 * One station's steps at server time. Undefined when any step lacks a server
 * timestamp. A server clock that was set back never makes a step earlier.
 */
function atServerTime(events: readonly PhaseEvent[]): PhaseEvent[] | undefined {
  const timed: PhaseEvent[] = [];
  let floor = 0;
  for (const event of events) {
    const second = serverFormSecond(events, receivedAtMs(event));
    if (second === undefined) {
      return undefined;
    }
    floor = Math.max(floor, second);
    timed.push({ ...event, formAtSecond: floor });
  }
  return timed;
}

/**
 * The record as the server saw it and the current station's form second now.
 * Undefined when that station has not started or has no server timestamps.
 */
export function examNow(
  record: ApiAssembledExamRunRecord,
  nowMs: number,
): { record: ApiAssembledExamRunRecord; nowFormSecond: number } | undefined {
  const current = [...record.orderedStations]
    .sort((left, right) => left.stationOrder - right.stationOrder)
    .find((station) => !stationEvents(record, station.stationRunId).some((event) => event.eventType === "station.advanced"));
  const events = current ? stationEvents(record, current.stationRunId) : [];
  const second = serverFormSecond(events, nowMs);
  const timed = atServerTime(events);
  if (!current || second === undefined || !timed) {
    return undefined;
  }
  return {
    record: {
      ...record,
      admittedPhaseEvents: [
        ...record.admittedPhaseEvents.filter((event) => event.stationRunId !== current.stationRunId),
        ...timed,
      ],
    },
    nowFormSecond: Math.max(second, timed.at(-1)?.formAtSecond ?? 0),
  };
}

export function examClockContract(decision: AssembledExamResumeDecision) {
  if (!decision.clock || !decision.selectedStation) {
    return null;
  }
  return {
    stationOrder: decision.selectedStation.stationOrder,
    nowFormSecond: decision.clock.nowFormSecond,
    remainingEncounterSeconds: decision.clock.remainingEncounterSeconds,
    remainingNoteSeconds: decision.clock.remainingNoteSeconds,
    overdueSteps: decision.clock.dueTimeoutTransitions.map((transition) => transition.eventType),
  };
}

/** When each step reached the server, and how long after its deadline. */
export function examStepTimes(record: ApiAssembledExamRunRecord): ExamStepTime[] {
  return [...record.orderedStations]
    .sort((left, right) => left.stationOrder - right.stationOrder)
    .flatMap((station) => {
      const window = record.timingPlan.stationWindows.find((entry) => entry.stationOrder === station.stationOrder);
      const events = stationEvents(record, station.stationRunId);
      const timed = atServerTime(events);
      const secondOf = (eventType: PhaseEvent["eventType"]) =>
        timed?.find((event) => event.eventType === eventType)?.formAtSecond;
      const deadlines = new Map<string, number>();
      const started = secondOf("encounter.started");
      const noteStarted = secondOf("note.started");
      if (window && started !== undefined) {
        deadlines.set("encounter.ended", started + window.encounter.endsAtSecond - window.encounter.startsAtSecond);
      }
      if (window && noteStarted !== undefined) {
        deadlines.set("note.submitted", noteStarted + window.note.endsAtSecond - window.note.startsAtSecond);
      }
      return events.map((event) => {
        const second = secondOf(event.eventType);
        const deadline = deadlines.get(event.eventType);
        const over = second === undefined || deadline === undefined ? 0 : second - deadline;
        return {
          stationOrder: station.stationOrder,
          scenarioId: station.scenarioId,
          eventType: event.eventType,
          reportedFormSecond: event.formAtSecond,
          serverFormSecond: second ?? null,
          lateBySeconds: over > ARRIVAL_ALLOWANCE_SECONDS ? over : 0,
        };
      });
    });
}
