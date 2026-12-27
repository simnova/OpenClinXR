import type { ExamFormRunState } from "@openclinxr/exam-assembly";
import { describe, expect, it, vi } from "vitest";
import {
  type AssembledStationApiClient,
  buildAssembledStationStartSessionInput,
  createStationApiClient,
  syncRemoteAssembledPhase,
} from "./station-api-client.js";

describe("syncRemoteAssembledPhase", () => {
  it("reports a rejected note-start with its step and error message", async () => {
    const submitNote = vi.fn().mockResolvedValue(undefined);
    const client = {
      startNote: vi.fn().mockRejectedValue(new Error("remote note unavailable")),
      submitNote,
    } as unknown as AssembledStationApiClient;

    await expect(syncRemoteAssembledPhase({
      client,
      stationRunId: "station-run-1",
      kind: "submit_note",
      atSecond: 42,
      noteText: "Learner note",
    })).resolves.toEqual({
      ok: false,
      step: "start_note",
      errorMessage: "remote note unavailable",
    });
    expect(submitNote).toHaveBeenCalledWith("station-run-1", {
      atSecond: 42,
      text: "Learner note",
    });
  });

  it("reports both failures in attempt order when note-start and submission reject", async () => {
    const client = {
      startNote: vi.fn().mockRejectedValue(new Error("note already started")),
      submitNote: vi.fn().mockRejectedValue(new Error("submission unavailable")),
    } as unknown as AssembledStationApiClient;

    await expect(syncRemoteAssembledPhase({
      client,
      stationRunId: "station-run-2",
      kind: "note_timer_elapsed",
      atSecond: 60,
      noteText: "Timed learner note",
    })).resolves.toEqual({
      ok: false,
      step: "start_note",
      errorMessage: "note already started",
      failures: [
        { step: "start_note", errorMessage: "note already started" },
        { step: "submit_note", errorMessage: "submission unavailable" },
      ],
    });
  });
});

const examRunFixture = {
  examRunId: "exam_run_consent_001",
  queue: {
    stationQueue: [
      {
        scenarioId: "scenario_a",
        stationOrder: 2,
        timing: {
          doorway: { startsAtSecond: 0, endsAtSecond: 60 },
          encounter: { startsAtSecond: 60, endsAtSecond: 960 },
          note: { startsAtSecond: 960, endsAtSecond: 1560 },
        },
      },
    ],
  },
} as unknown as ExamFormRunState;

describe("buildAssembledStationStartSessionInput consent", () => {
  it("passes consentAccepted false through without an exam run", () => {
    expect(buildAssembledStationStartSessionInput({
      learnerId: "learner_001",
      scenarioId: "scenario_a",
      consentAccepted: false,
      examRun: null,
    })).toEqual({
      learnerId: "learner_001",
      consentAccepted: false,
      scenarioId: "scenario_a",
    });
  });

  it("passes consentAccepted true through without an exam run", () => {
    expect(buildAssembledStationStartSessionInput({
      learnerId: "learner_001",
      scenarioId: "scenario_a",
      consentAccepted: true,
      examRun: null,
    }).consentAccepted).toBe(true);
  });

  it("passes consentAccepted false through with an exam run, keeping assembled context", () => {
    const body = buildAssembledStationStartSessionInput({
      learnerId: "learner_001",
      scenarioId: "scenario_a",
      consentAccepted: false,
      examRun: examRunFixture,
    });
    expect(body.consentAccepted).toBe(false);
    expect(body.assembledStation).toEqual({
      examRunId: "exam_run_consent_001",
      scenarioId: "scenario_a",
      stationOrder: 2,
      formTiming: {
        doorway: { startsAtSecond: 0, endsAtSecond: 60 },
        encounter: { startsAtSecond: 60, endsAtSecond: 960 },
        note: { startsAtSecond: 960, endsAtSecond: 1560 },
      },
    });
  });

  it("passes consentAccepted true through with an exam run", () => {
    const body = buildAssembledStationStartSessionInput({
      learnerId: "learner_001",
      scenarioId: "scenario_a",
      consentAccepted: true,
      examRun: examRunFixture,
    });
    expect(body.consentAccepted).toBe(true);
    expect(body.assembledStation?.examRunId).toBe("exam_run_consent_001");
  });
});

describe("assembled station client consent guard", () => {
  it("rejects an unconsented startSession with zero fetch calls", async () => {
    const requests: RecordedRequest[] = [];
    const client = createStationApiClient({
      baseUrl: "http://localhost:8787",
      fetch: recordingFetch(requests, {
        stationRunId: "run_001",
        scenarioId: "scenario_a",
        phase: "doorway",
      }),
    });

    await expect(client.startSession(buildAssembledStationStartSessionInput({
      learnerId: "learner_001",
      scenarioId: "scenario_a",
      consentAccepted: false,
      examRun: examRunFixture,
    }))).rejects.toThrow(/consent/);
    expect(requests).toHaveLength(0);
  });

  it("posts exactly one consented startSession with assembled context unchanged", async () => {
    const requests: RecordedRequest[] = [];
    const client = createStationApiClient({
      baseUrl: "http://localhost:8787",
      fetch: recordingFetch(requests, {
        stationRunId: "run_001",
        scenarioId: "scenario_a",
        phase: "doorway",
      }),
    });

    await client.startSession(buildAssembledStationStartSessionInput({
      learnerId: "learner_001",
      scenarioId: "scenario_a",
      consentAccepted: true,
      examRun: examRunFixture,
    }));

    expect(requests).toEqual([
      {
        url: "http://localhost:8787/sessions",
        method: "POST",
        body: {
          learnerId: "learner_001",
          consentAccepted: true,
          scenarioId: "scenario_a",
          assembledStation: {
            examRunId: "exam_run_consent_001",
            scenarioId: "scenario_a",
            stationOrder: 2,
            formTiming: {
              doorway: { startsAtSecond: 0, endsAtSecond: 60 },
              encounter: { startsAtSecond: 60, endsAtSecond: 960 },
              note: { startsAtSecond: 960, endsAtSecond: 1560 },
            },
          },
        },
      },
    ]);
  });
});

type RecordedRequest = {
  url: string;
  method: string;
  body: unknown;
};

function recordingFetch(requests: RecordedRequest[], responseBody: unknown): typeof fetch {
  return async (input, init) => {
    requests.push({
      url: input.toString(),
      method: init?.method ?? "GET",
      body: init?.body ? JSON.parse(init.body.toString()) : undefined,
    });
    return new Response(JSON.stringify(responseBody), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
}
