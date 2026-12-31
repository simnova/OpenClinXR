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

  it("ends the encounter and starts the note as the signed-in learner", async () => {
    const seen: Array<[string, string | null]> = [];
    const client = createAssembledStationApiClient({
      baseUrl: "http://localhost:8787",
      getAccessToken: () => "learner-token",
      fetch: async (input, init) => {
        seen.push([input.toString(), new Headers(init?.headers).get("authorization")]);
        return new Response("{}", { status: 200 });
      },
    });

    await client.endEncounter("run/1", { atSecond: 960 });
    await client.startNote("run/1", { atSecond: 960 });
    expect(seen).toEqual([
      ["http://localhost:8787/sessions/run%2F1/end-encounter", "Bearer learner-token"],
      ["http://localhost:8787/sessions/run%2F1/start-note", "Bearer learner-token"],
    ]);
  });

  it("never calls unsaved work saved when the station is not open on the server", async () => {
    const client = createAssembledStationApiClient({ baseUrl: "http://localhost:8787" });
    const sync = { kind: "submit_note", atSecond: 10, noteText: "note", stationRunId: undefined } as const;
    await expect(syncRemoteAssembledPhase({ ...sync, client })).resolves.toMatchObject({ ok: false, step: "open_station" });
    await expect(syncRemoteAssembledPhase({ ...sync, client: undefined })).resolves.toEqual({ ok: true });
  });

  it("sends an encounter end the server missed, so the note is still saved", async () => {
    const calls: string[] = [];
    const client = {
      startNote: async () => {
        calls.push("start-note");
        if (!calls.includes("end-encounter")) throw new Error("Cannot start note during encounter");
      },
      endEncounter: async () => void calls.push("end-encounter"),
      submitNote: async () => void calls.push("note"),
    } as unknown as AssembledStationApiClient;
    await expect(syncRemoteAssembledPhase({
      client, stationRunId: "run_1", kind: "submit_note", atSecond: 10, noteText: "note",
    })).resolves.toEqual({ ok: true });
    expect(calls).toEqual(["start-note", "end-encounter", "start-note", "note"]);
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
