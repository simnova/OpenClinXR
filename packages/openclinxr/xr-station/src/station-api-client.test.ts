import { describe, expect, it, vi } from "vitest";
import {
  type AssembledStationApiClient,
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
