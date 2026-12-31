/**
 * Station API client surface for assembled-station session start.
 * Wraps api-client so startSession can carry validated assembled identity
 * without widening the standalone request type used by existing tests.
 */

import type { ExamFormRunState } from "@openclinxr/exam-assembly";
import {
  createStationApiClient as createBaseStationApiClient,
  createStationApiPersistenceSink,
  type RuntimeSessionSummary,
  type StartSessionRequest,
  type StationApiClient,
  type StationApiClientOptions,
} from "@xr-station-lib/station-api";

export {
  createStationApiPersistenceSink,
  type RuntimeSessionSummary,
  type StationApiClient,
  type StationApiClientOptions,
};

export type AssembledStationFormWindow = {
  startsAtSecond: number;
  endsAtSecond: number;
};

export type AssembledStationContextPayload = {
  examRunId: string;
  scenarioId: string;
  stationOrder: number;
  formTiming: {
    doorway?: AssembledStationFormWindow;
    encounter: AssembledStationFormWindow;
    note: AssembledStationFormWindow;
  };
};

export type AssembledStartSessionRequest = StartSessionRequest & {
  scenarioId?: string;
  assembledStation?: AssembledStationContextPayload;
  resumeExamRunId?: string;
};

export type AssembledStationApiClient = Omit<StationApiClient, "startSession"> & {
  startSession(input: AssembledStartSessionRequest): Promise<RuntimeSessionSummary>;
};

type RemoteAssembledPhaseSyncFailure = {
  step: "open_station" | "end_encounter" | "start_note" | "submit_note";
  errorMessage: string;
};

export type RemoteAssembledPhaseSyncResult =
  | { ok: true }
  | (RemoteAssembledPhaseSyncFailure & {
      ok: false;
      failures?: RemoteAssembledPhaseSyncFailure[];
    });

export function createStationApiClient(options: StationApiClientOptions): AssembledStationApiClient {
  const client = createBaseStationApiClient(options);
  return {
    ...client,
    startSession: (input) => client.startSession(input as StartSessionRequest),
  };
}

export async function syncRemoteAssembledPhase(input: {
  client: AssembledStationApiClient | undefined;
  stationRunId: string | undefined;
  kind: "end_encounter" | "submit_note" | "encounter_timer_elapsed" | "note_timer_elapsed";
  atSecond: number;
  noteText: string;
}): Promise<RemoteAssembledPhaseSyncResult> {
  if (!input.client) {
    return { ok: true };
  }
  if (!input.stationRunId) {
    return { ok: false, step: "open_station", errorMessage: "the station is not open on the server, so nothing is saved there" };
  }
  if (input.kind === "end_encounter" || input.kind === "encounter_timer_elapsed") {
    try {
      await input.client.endEncounter(input.stationRunId, { atSecond: input.atSecond });
      return { ok: true };
    } catch (error) {
      return { ok: false, ...remotePhaseSyncFailure("end_encounter", error) };
    }
  }
  let firstFailure: RemoteAssembledPhaseSyncFailure | undefined;
  try {
    await input.client.startNote(input.stationRunId, { atSecond: input.atSecond });
  } catch (error) {
    // The server may have missed the end of the encounter: send it, then the note can start.
    const caughtUp = await endEncounterThenStartNote(input.client, input.stationRunId, input.atSecond);
    if (!caughtUp) firstFailure = remotePhaseSyncFailure("start_note", error);
  }
  try {
    await input.client.submitNote(input.stationRunId, { atSecond: input.atSecond, text: input.noteText });
  } catch (error) {
    const submitFailure = remotePhaseSyncFailure("submit_note", error);
    if (firstFailure) {
      return {
        ok: false,
        ...firstFailure,
        failures: [firstFailure, submitFailure],
      };
    }
    return { ok: false, ...submitFailure };
  }
  return firstFailure ? { ok: false, ...firstFailure } : { ok: true };
}

async function endEncounterThenStartNote(client: AssembledStationApiClient, stationRunId: string, atSecond: number): Promise<boolean> {
  try {
    await client.endEncounter(stationRunId, { atSecond });
    await client.startNote(stationRunId, { atSecond });
    return true;
  } catch {
    return false;
  }
}

function remotePhaseSyncFailure(
  step: "end_encounter" | "start_note" | "submit_note",
  error: unknown,
): RemoteAssembledPhaseSyncFailure {
  return {
    step,
    errorMessage: error instanceof Error ? error.message : String(error),
  };
}

export function buildAssembledStationStartSessionInput(input: {
  learnerId: string;
  scenarioId: string;
  /** The page's exam run, which also covers stations the server's exam does not have. */
  examRunId: string;
  examRun: ExamFormRunState | null;
}): AssembledStartSessionRequest {
  const request: AssembledStartSessionRequest = {
    learnerId: input.learnerId,
    consentAccepted: true,
    scenarioId: input.scenarioId,
    // A generated practice id is reused by later visits: practice starts over instead.
    ...(input.examRunId.startsWith("local_") ? {} : { resumeExamRunId: input.examRunId }),
  };
  const station = input.examRun?.queue.stationQueue.find((item) => item.scenarioId === input.scenarioId);
  if (
    !input.examRun
    || !station
    || typeof station.scenarioId !== "string"
    || station.scenarioId !== input.scenarioId
    || !Number.isInteger(station.stationOrder)
    || station.stationOrder < 1
  ) {
    return request;
  }
  // The learner may start at once, end early and run over, so every step is
  // allowed from the station's start on. The server's exam record judges lateness.
  const anyTime = { startsAtSecond: station.timing.doorway.startsAtSecond, endsAtSecond: Number.MAX_SAFE_INTEGER };
  request.assembledStation = {
    examRunId: input.examRun.examRunId,
    scenarioId: station.scenarioId,
    stationOrder: station.stationOrder,
    formTiming: {
      doorway: {
        startsAtSecond: station.timing.doorway.startsAtSecond,
        endsAtSecond: station.timing.doorway.endsAtSecond,
      },
      encounter: anyTime,
      note: anyTime,
    },
  };
  return request;
}
