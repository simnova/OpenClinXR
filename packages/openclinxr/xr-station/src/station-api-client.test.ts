import { describe, expect, it, vi } from "vitest";
import {
  type AssembledStationApiClient,
  createAssembledStationApiClient,
  syncRemoteAssembledPhase,
} from "@openclinxr/xr-station";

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

  it("the assembled client mints exam-room tickets with its configured token", async () => {
    const seen: Array<{ url: string; authorization: string | null; body: unknown }> = [];
    const client = createAssembledStationApiClient({
      baseUrl: "http://localhost:8787",
      accessToken: "test-token",
      fetch: async (input, init) => {
        seen.push({
          url: input.toString(),
          authorization: new Headers(init?.headers).get("authorization"),
          body: init?.body ? JSON.parse(init.body.toString()) : undefined,
        });
        return new Response(JSON.stringify({ ticket: "signed-ticket-value", expiresAt: 42 }), { status: 200 });
      },
    });

    await expect(client.createExamRoomTicket({ purpose: "review", room: "encounter" })).resolves.toEqual({
      ticket: "signed-ticket-value",
      expiresAt: 42,
    });
    expect(seen).toEqual([
      {
        url: "http://localhost:8787/exam-room/tickets",
        authorization: "Bearer test-token",
        body: { purpose: "review", room: "encounter" },
      },
    ]);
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
