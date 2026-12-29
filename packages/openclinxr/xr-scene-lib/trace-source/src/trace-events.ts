/** Trace-events payload parsing + active station identity (split from learner-phase-trace-source.ts). */

import type { ExamFormRunState } from "@openclinxr/exam-assembly";
import { type TraceEvent, validateTraceEvent } from "@openclinxr/shared-schemas";

export type LearnerStationTraceIdentity = {
  examRunId: string;
  stationRunId: string;
  scenarioId: string;
  stationOrder: number;
};

export class MalformedTraceEventsPayloadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MalformedTraceEventsPayloadError";
  }
}

/**
 * Active station identity from the assembled exam-form run.
 * Derived stationRunId is local-store convention only; pass the API session id to fetch.
 */
export function resolveActiveLearnerStationTraceIdentity(input: {
  examRun: ExamFormRunState;
  stationRunId?: string;
}): LearnerStationTraceIdentity | null {
  const station = input.examRun.queue.stationQueue[input.examRun.currentStationIndex];
  if (!station || typeof station.scenarioId !== "string" || station.scenarioId.length === 0) {
    return null;
  }
  if (!Number.isInteger(station.stationOrder) || station.stationOrder < 1) {
    return null;
  }
  const derived = `station_run_${input.examRun.examRunId}_${station.scenarioId}_${station.stationOrder}`;
  const override = input.stationRunId?.trim();
  return {
    examRunId: input.examRun.examRunId,
    stationRunId: override && override.length > 0 ? override : derived,
    scenarioId: station.scenarioId,
    stationOrder: station.stationOrder,
  };
}

export function parseTraceEventsPayload(body: unknown): TraceEvent[] {
  if (!Array.isArray(body)) {
    throw new MalformedTraceEventsPayloadError("trace_events_payload_malformed: expected array");
  }
  const events: TraceEvent[] = [];
  for (const item of body) {
    const validation = validateTraceEvent(item);
    if (!validation.ok) {
      throw new MalformedTraceEventsPayloadError(
        `trace_events_payload_malformed: ${validation.errors.join("; ")}`,
      );
    }
    events.push(item as TraceEvent);
  }
  return events;
}
